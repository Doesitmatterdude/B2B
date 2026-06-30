import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { LOT_STATUS_ORDER, type LotStatus } from '@bls/shared';
import { LotsService } from '../../src/modules/lots/lots.service';
import { ContextService, type RequestContext } from '../../src/prisma/context.service';
import { TenancyService } from '../../src/modules/tenancy/tenancy.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import type { Prisma } from '@prisma/client';

// Feature: bucato-laundry-service, Property 13: Status history append on
// transition — For any accepted Lot status transition, exactly one
// status-history record is appended containing the previous status, the new
// status, the acting user identifier, and a UTC timestamp.
// Validates: Requirements 13.6

interface MemLot {
  id: string;
  tenantId: string;
  clientId: string;
  status: string;
  blocked: boolean;
  version: number;
  deliveredPending: boolean;
}
interface MemHistoryRow {
  tenantId: string;
  clientId: string;
  lotId: string;
  fromStatus: string | null;
  toStatus: string;
  actingUserId: string;
  overrideReason?: string | null;
  createdAt: Date;
}

function buildLotsHarness() {
  const lots: MemLot[] = [];
  const history: MemHistoryRow[] = [];
  const auditLogs: unknown[] = [];

  const contextService = {
    runInContext: <T>(
      _ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => {
      const tx = {
        lot: {
          async findUnique(args: { where: { id: string } }) {
            const lot = lots.find((l) => l.id === args.where.id);
            // Return a copy so the service can capture fromStatus before update.
            return lot ? { ...lot } : null;
          },
          async update(args: { where: { id: string }; data: Record<string, unknown> }) {
            const lot = lots.find((l) => l.id === args.where.id);
            if (!lot) throw new Error('not found');
            if (typeof args.data.status === 'string') lot.status = args.data.status;
            const v = args.data.version as { increment?: number } | undefined;
            if (v?.increment) lot.version += v.increment;
            return { id: lot.id };
          },
        },
        lotStatusHistory: {
          async create(args: { data: Record<string, unknown> }) {
            history.push({
              tenantId: args.data.tenantId as string,
              clientId: args.data.clientId as string,
              lotId: args.data.lotId as string,
              fromStatus: (args.data.fromStatus as string) ?? null,
              toStatus: args.data.toStatus as string,
              actingUserId: args.data.actingUserId as string,
              overrideReason: args.data.overrideReason as string | undefined,
              createdAt: new Date(),
            });
            return { id: randomUUID() };
          },
        },
        pendingItem: {
          async count() {
            return 0;
          },
        },
        auditLog: {
          async create(args: { data: Record<string, unknown> }) {
            auditLogs.push(args.data);
            return { id: randomUUID() };
          },
        },
      } as unknown as Prisma.TransactionClient;
      return fn(tx);
    },
  } as unknown as ContextService;

  const tenancy = new TenancyService();
  const lotsService = new LotsService(
    contextService,
    tenancy,
    new AuditService(contextService, tenancy),
  );
  return { lotsService, lots, history, auditLogs };
}

function adminPrincipal(tenantId: string): AuthPrincipal {
  return {
    userId: randomUUID(),
    tenantId,
    role: 'ADMIN',
    clientScope: [],
  };
}

// Generate pairs of (current, target) where target is the immediate successor.
const forwardPairArb = fc.integer({ min: 0, max: LOT_STATUS_ORDER.length - 2 }).map(
  (idx) =>
    [LOT_STATUS_ORDER[idx], LOT_STATUS_ORDER[idx + 1]] as [LotStatus, LotStatus],
);

// Generate backward pairs (target earlier than current) for Admin override.
const backwardPairArb = fc
  .integer({ min: 1, max: LOT_STATUS_ORDER.length - 1 })
  .chain((currentIdx) =>
    fc.integer({ min: 0, max: currentIdx - 1 }).map(
      (targetIdx) =>
        [LOT_STATUS_ORDER[currentIdx], LOT_STATUS_ORDER[targetIdx]] as [
          LotStatus,
          LotStatus,
        ],
    ),
  );

// Override reason 10-500 chars.
const reasonArb = fc.string({ minLength: 10, maxLength: 100 });

describe('Property 13: status history append on transition', () => {
  it('appends exactly one history record (from, to, user, UTC) on every accepted forward transition', async () => {
    await fc.assert(
      fc.asyncProperty(forwardPairArb, async ([current, target]) => {
        const { lotsService, lots, history } = buildLotsHarness();
        const tenantId = randomUUID();
        const clientId = randomUUID();
        const lotId = randomUUID();
        const principal = adminPrincipal(tenantId);

        lots.push({
          id: lotId,
          tenantId,
          clientId,
          status: current,
          blocked: false,
          version: 0,
          deliveredPending: false,
        });

        const historyBefore = history.length;
        await lotsService.transition(principal, lotId, {
          targetStatus: target,
          baseVersion: 0,
        });

        // Exactly one new history row was appended.
        expect(history.length).toBe(historyBefore + 1);
        const record = history[history.length - 1];
        expect(record.fromStatus).toBe(current);
        expect(record.toStatus).toBe(target);
        expect(record.actingUserId).toBe(principal.userId);
        expect(record.lotId).toBe(lotId);
        expect(record.createdAt).toBeInstanceOf(Date);
      }),
      { numRuns: 100 },
    );
  });

  it('appends exactly one history record on every accepted backward override', async () => {
    await fc.assert(
      fc.asyncProperty(
        backwardPairArb,
        reasonArb,
        async ([current, target], reason) => {
          const { lotsService, lots, history, auditLogs } = buildLotsHarness();
          const tenantId = randomUUID();
          const clientId = randomUUID();
          const lotId = randomUUID();
          const principal = adminPrincipal(tenantId);

          lots.push({
            id: lotId,
            tenantId,
            clientId,
            status: current,
            blocked: false,
            version: 0,
            deliveredPending: false,
          });

          const historyBefore = history.length;
          await lotsService.transition(principal, lotId, {
            targetStatus: target,
            baseVersion: 0,
            overrideReason: reason,
          });

          // Exactly one new history row was appended.
          expect(history.length).toBe(historyBefore + 1);
          const record = history[history.length - 1];
          expect(record.fromStatus).toBe(current);
          expect(record.toStatus).toBe(target);
          expect(record.actingUserId).toBe(principal.userId);
          expect(record.lotId).toBe(lotId);
          expect(record.createdAt).toBeInstanceOf(Date);

          // Backward override also produces an audit log.
          expect(auditLogs.length).toBeGreaterThanOrEqual(1);
        },
      ),
      { numRuns: 100 },
    );
  });
});
