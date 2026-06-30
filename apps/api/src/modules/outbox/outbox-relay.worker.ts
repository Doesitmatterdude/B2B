import { Inject, Injectable, Logger } from '@nestjs/common';
import { ContextService } from '../../prisma/context.service';
import { QUEUE_PORT, type QueuePort } from '../jobs/queue.config';

/** Tunables for the relay's claim/lease/backoff behaviour. */
export interface OutboxRelayOptions {
  /** Max rows claimed per tenant per drain pass. */
  batchSize: number;
  /** Max delivery attempts before a row is marked FAILED (Req 25.2). */
  maxAttempts: number;
  /**
   * Lease duration (ms): when a row is claimed it is moved to PROCESSING and its
   * `availableAt` is pushed `leaseMs` into the future. If the process crashes
   * before the row is marked DONE, the lease expires and a later drain reclaims
   * the row back to PENDING for re-delivery — this is what makes delivery
   * survive a restart and be at-least-once (Req 25.3, Property 25).
   */
  leaseMs: number;
  /** Base backoff (ms) applied (exponentially) when a delivery attempt fails. */
  backoffBaseMs: number;
}

export const DEFAULT_RELAY_OPTIONS: OutboxRelayOptions = {
  batchSize: 50,
  maxAttempts: 5,
  leaseMs: 30_000,
  backoffBaseMs: 1_000,
};

interface ClaimedRow {
  id: string;
  type: string;
  payload: unknown;
  attempts: number;
}

/**
 * Outbox relay worker (design "Reliable Asynchronous Processing" > Outbox relay
 * worker). Drains `PENDING` Outbox rows ordered by `availableAt`, marks them
 * `PROCESSING`, and enqueues a corresponding durable BullMQ job via the
 * {@link QueuePort}. On success the row becomes `DONE` (`processedAt` set); on a
 * transient failure `attempts` increments and `availableAt` is pushed out for
 * exponential backoff, until `maxAttempts` is reached and the row becomes
 * `FAILED` (Req 25.1-25.3).
 *
 * Outbox is a tenant-scoped table under RLS, so every read/update runs inside
 * {@link ContextService.runInContext} with an Admin context for the target
 * tenant — the same isolation machinery used by domain writes.
 */
@Injectable()
export class OutboxRelayWorker {
  private readonly logger = new Logger(OutboxRelayWorker.name);
  private readonly opts: OutboxRelayOptions;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly context: ContextService,
    @Inject(QUEUE_PORT) private readonly queue: QueuePort,
    options: Partial<OutboxRelayOptions> = {},
  ) {
    this.opts = { ...DEFAULT_RELAY_OPTIONS, ...options };
  }

  /**
   * Drain a single tenant's actionable Outbox rows once. Returns the number of
   * rows successfully delivered (marked DONE) in this pass.
   */
  async drainTenant(tenantId: string): Promise<number> {
    const claimed = await this.claim(tenantId);
    let delivered = 0;

    for (const row of claimed) {
      try {
        // Enqueue happens AFTER the claim has committed, so a crash here leaves
        // the row leased in PROCESSING; the lease later expires and the row is
        // reclaimed and re-enqueued -> at-least-once delivery.
        await this.queue.add(row.type, {
          outboxId: row.id,
          tenantId,
          type: row.type,
          payload: row.payload,
        });
        await this.markDone(tenantId, row.id);
        delivered += 1;
      } catch (err) {
        await this.markFailedOrRetry(tenantId, row);
        this.logger.warn(
          `outbox relay enqueue failed for ${row.id} (attempt ${
            row.attempts + 1
          }): ${(err as Error).message}`,
        );
      }
    }
    return delivered;
  }

  /** Drain many tenants in one pass (used by the polling loop). */
  async drainOnce(tenantIds: string[]): Promise<number> {
    let total = 0;
    for (const tenantId of tenantIds) {
      total += await this.drainTenant(tenantId);
    }
    return total;
  }

  /**
   * Atomically reclaim expired PROCESSING leases and claim up to `batchSize`
   * actionable PENDING rows, moving them to PROCESSING with a fresh lease. All
   * within one tenant-scoped transaction so two relay instances cannot claim the
   * same row.
   */
  private async claim(tenantId: string): Promise<ClaimedRow[]> {
    return this.context.runInContext(
      { tenantId, role: 'ADMIN' },
      async (tx) => {
        const now = new Date();

        // Crash recovery: expired PROCESSING leases go back to PENDING.
        await tx.outbox.updateMany({
          where: { status: 'PROCESSING', availableAt: { lte: now } },
          data: { status: 'PENDING' },
        });

        const rows = await tx.outbox.findMany({
          where: { status: 'PENDING', availableAt: { lte: now } },
          orderBy: { availableAt: 'asc' },
          take: this.opts.batchSize,
          select: { id: true, type: true, payload: true, attempts: true },
        });

        if (rows.length === 0) return [];

        const leaseUntil = new Date(now.getTime() + this.opts.leaseMs);
        await tx.outbox.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { status: 'PROCESSING', availableAt: leaseUntil },
        });

        return rows as ClaimedRow[];
      },
    );
  }

  /** Mark a delivered row DONE (terminal). */
  private async markDone(tenantId: string, id: string): Promise<void> {
    await this.context.runInContext({ tenantId, role: 'ADMIN' }, async (tx) => {
      await tx.outbox.updateMany({
        where: { id },
        data: { status: 'DONE', processedAt: new Date() },
      });
    });
  }

  /**
   * Increment attempts; if the cap is reached mark FAILED, otherwise return the
   * row to PENDING with an exponential-backoff `availableAt` for a later retry.
   */
  private async markFailedOrRetry(
    tenantId: string,
    row: ClaimedRow,
  ): Promise<void> {
    const nextAttempts = row.attempts + 1;
    await this.context.runInContext({ tenantId, role: 'ADMIN' }, async (tx) => {
      if (nextAttempts >= this.opts.maxAttempts) {
        await tx.outbox.updateMany({
          where: { id: row.id },
          data: { status: 'FAILED', attempts: nextAttempts },
        });
        return;
      }
      const delay = this.opts.backoffBaseMs * 2 ** row.attempts;
      await tx.outbox.updateMany({
        where: { id: row.id },
        data: {
          status: 'PENDING',
          attempts: nextAttempts,
          availableAt: new Date(Date.now() + delay),
        },
      });
    });
  }

  /**
   * Start a polling loop that drains the tenants returned by `listTenantIds`.
   * Tenant discovery is injected because it requires a cross-tenant query
   * resolved by the tenancy layer (wired in a later milestone); until then the
   * loop is inert. `drainTenant`/`drainOnce` remain directly callable.
   */
  start(listTenantIds: () => Promise<string[]>, intervalMs = 1_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void (async () => {
        try {
          const tenantIds = await listTenantIds();
          if (tenantIds.length) await this.drainOnce(tenantIds);
        } catch (err) {
          this.logger.error(`outbox relay poll failed: ${(err as Error).message}`);
        }
      })();
    }, intervalMs);
    // Do not keep the event loop alive solely for the relay.
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
