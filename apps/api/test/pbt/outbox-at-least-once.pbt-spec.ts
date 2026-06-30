import fc from 'fast-check';
import type { JobsOptions } from 'bullmq';
import { OutboxService } from '../../src/modules/outbox/outbox.service';
import { OutboxRelayWorker } from '../../src/modules/outbox/outbox-relay.worker';
import type { QueuePort } from '../../src/modules/jobs/queue.config';
import { adminCtx, context, disconnect, prisma, resetDatabase } from './rls-db';

// Feature: bucato-laundry-service, Property 25: Outbox at-least-once delivery —
// For any committed alert-producing event, exactly one Outbox row is written
// within the same database transaction as the triggering change (committed if
// and only if the domain change commits), and that pending alert is eventually
// delivered at least once through the job queue with retries on transient
// failure, surviving a process restart so that the job is never lost.
// Validates: Requirements 25.1, 25.2, 25.3

const outbox = new OutboxService();

/**
 * In-memory {@link QueuePort} fake standing in for BullMQ so the property runs
 * deterministically without a live Redis. It records every delivered outbox id
 * (so duplicates are visible) and fails its first `failuresBudget` `add` calls
 * to simulate transient delivery failures that must be retried (Req 25.2).
 */
class FakeQueue implements QueuePort {
  readonly deliveries: string[] = [];
  private failsLeft: number;

  constructor(failuresBudget: number) {
    this.failsLeft = failuresBudget;
  }

  async add(_jobName: string, data: unknown, _opts?: JobsOptions): Promise<void> {
    if (this.failsLeft > 0) {
      this.failsLeft -= 1;
      throw new Error('simulated transient queue failure');
    }
    const { outboxId } = data as { outboxId: string };
    this.deliveries.push(outboxId);
  }

  /** Distinct outbox ids that were delivered at least once. */
  get deliveredIds(): Set<string> {
    return new Set(this.deliveries);
  }
}

interface EventSpec {
  commits: boolean;
}

const scenarioArb = fc.record({
  // 1..2 tenants, each with 1..6 alert-producing events; some commit, some abort.
  tenants: fc.array(
    fc.array(fc.record({ commits: fc.boolean() }), {
      minLength: 1,
      maxLength: 6,
    }),
    { minLength: 1, maxLength: 2 },
  ),
  // Transient queue failures to exercise retries (kept < maxAttempts so every
  // committed row still eventually delivers).
  failuresBudget: fc.integer({ min: 0, max: 3 }),
  // Fraction (percent) of committed rows to force into an EXPIRED PROCESSING
  // lease, simulating rows a previous worker claimed before a crash/restart.
  crashPercent: fc.integer({ min: 0, max: 100 }),
});

describe('Property 25: outbox at-least-once delivery', () => {
  afterAll(async () => {
    await resetDatabase();
    await disconnect();
  });

  it('writes exactly one outbox row per committed event and delivers it at least once across a simulated restart', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (scenario) => {
        await resetDatabase();

        const tenantIds = scenario.tenants.map(
          (_t, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        );

        let committedTotal = 0;
        let abortedTotal = 0;

        // ── 1. Atomicity: write domain change + outbox row in the SAME tx ─────
        for (let t = 0; t < scenario.tenants.length; t++) {
          const tenantId = tenantIds[t];
          const events: EventSpec[] = scenario.tenants[t];

          for (let e = 0; e < events.length; e++) {
            const marker = `${tenantId}:${e}`;
            const ev = events[e];
            try {
              await context.runInContext(adminCtx(tenantId), async (tx) => {
                // Domain change (tenant-scoped) ...
                await tx.machine.create({
                  data: { tenantId, name: marker, kind: 'washer' },
                });
                // ... plus the outbox row, atomically (Req 25.1).
                await outbox.write(tx, {
                  tenantId,
                  type: 'TEST_ALERT',
                  payload: { marker },
                });
                if (!ev.commits) {
                  // Abort AFTER both writes -> neither must persist.
                  throw new Error('forced abort');
                }
              });
              committedTotal += 1;
            } catch {
              abortedTotal += 1;
            }
          }
        }

        // Atomicity assertions: outbox rows and domain rows exist iff committed.
        for (let t = 0; t < scenario.tenants.length; t++) {
          const tenantId = tenantIds[t];
          const committedHere = scenario.tenants[t].filter(
            (ev) => ev.commits,
          ).length;
          const [outboxCount, machineCount] = await context.runInContext(
            adminCtx(tenantId),
            async (tx) =>
              Promise.all([tx.outbox.count(), tx.machine.count()]),
          );
          // Exactly one outbox row per committed event; none for aborted.
          expect(outboxCount).toBe(committedHere);
          expect(machineCount).toBe(committedHere);
        }

        // ── 2. Simulate a process restart: force a subset of PENDING rows into
        //       an expired PROCESSING lease (a previous worker claimed them then
        //       died). The relay must reclaim and re-deliver them (Req 25.3). ──
        const past = new Date(Date.now() - 60_000);
        for (const tenantId of tenantIds) {
          await context.runInContext(adminCtx(tenantId), async (tx) => {
            const pending = await tx.outbox.findMany({ select: { id: true } });
            const n = Math.floor((pending.length * scenario.crashPercent) / 100);
            const ids = pending.slice(0, n).map((r) => r.id);
            if (ids.length) {
              await tx.outbox.updateMany({
                where: { id: { in: ids } },
                data: { status: 'PROCESSING', availableAt: past },
              });
            }
          });
        }

        // ── 3. Drain with a flaky queue until everything is DONE ──────────────
        const queue = new FakeQueue(scenario.failuresBudget);
        const relay = new OutboxRelayWorker(context, queue, {
          batchSize: 100,
          maxAttempts: 10, // > failuresBudget so transient failures never exhaust
          leaseMs: 1_000,
          backoffBaseMs: 0, // retried rows become immediately claimable again
        });

        const remaining = async (): Promise<number> => {
          let count = 0;
          for (const tenantId of tenantIds) {
            count += await context.runInContext(adminCtx(tenantId), (tx) =>
              tx.outbox.count({
                where: { status: { in: ['PENDING', 'PROCESSING'] } },
              }),
            );
          }
          return count;
        };

        const budget = (committedTotal + 1) * 12 + scenario.failuresBudget + 20;
        let passes = 0;
        while ((await remaining()) > 0 && passes < budget) {
          await relay.drainOnce(tenantIds);
          passes += 1;
        }

        // Every committed outbox row reached a terminal DONE state ...
        expect(await remaining()).toBe(0);

        let doneTotal = 0;
        const committedOutboxIds = new Set<string>();
        for (const tenantId of tenantIds) {
          const rows = await context.runInContext(adminCtx(tenantId), (tx) =>
            tx.outbox.findMany({ select: { id: true, status: true } }),
          );
          for (const r of rows) {
            committedOutboxIds.add(r.id);
            if (r.status === 'DONE') doneTotal += 1;
          }
        }
        expect(doneTotal).toBe(committedTotal);

        // ... and each was delivered through the queue AT LEAST once.
        for (const id of committedOutboxIds) {
          expect(queue.deliveredIds.has(id)).toBe(true);
        }
        expect(queue.deliveries.length).toBeGreaterThanOrEqual(committedTotal);

        // Aborted events left no trace (sanity on the counter).
        expect(committedTotal + abortedTotal).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  }, 600_000);

  // Keep the shared prisma client referenced in this module's scope.
  void prisma;
});
