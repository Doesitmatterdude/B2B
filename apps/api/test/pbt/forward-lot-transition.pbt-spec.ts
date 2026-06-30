import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { LOT_STATUS_ORDER, type LotStatus } from '@bls/shared';
import { AppException } from '../../src/common/errors/error-codes';
import { LotsService } from '../../src/modules/lots/lots.service';
import { ContextService, type RequestContext } from '../../src/prisma/context.service';
import { TenancyService } from '../../src/modules/tenancy/tenancy.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import type { Prisma } from '@prisma/client';

// Feature: bucato-laundry-service, Property 12: Forward lot transition by
// exactly one status — For any current Lot status and target status, a forward
// transition is accepted if and only if the target is the immediate successor
// in the order COLLECTED, TAGGED, WASHED, DRYING, IRONED, PACKED, READY,
// DELIVERED, COMPLETED; otherwise the transition is rejected and the current
// status is retained.
// Validates: Requirements 13.1, 13.2

interface MemLot {
  id: string;
  tenantId: string;
  clientId: string;
  status: string;
  blocked: boolean;
  version: number;
  deliveredPending: boolean;
}
interface MemHistory {
  tenantId: string;
  lotId: string;
  fromStatus: string | null;
  toStatus: string;
  actingUserId: string;
}

function buildLotsHarness() {
  const lots: MemLot[] = [];
  const history: MemHistory[] = [];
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
            // Return a snapshot copy so the service can capture fromStatus before update.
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
              lotId: args.data.lotId as string,
              fromStatus: (args.data.fromStatus as string) ?? null,
              toStatus: args.data.toStatus as string,
              actingUserId: args.data.actingUserId as string,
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

// Generate a random current status and a random target status.
const currentStatusArb = fc.constantFrom(...LOT_STATUS_ORDER);
const targetStatusArb = fc.constantFrom(...LOT_STATUS_ORDER);

describe('Property 12: forward lot transition by exactly one status', () => {
  it('accepts forward-by-one and rejects all other forward targets, retaining current status', async () => {
    await fc.assert(
      fc.asyncProperty(
        currentStatusArb,
        targetStatusArb,
        async (currentStatus: LotStatus, targetStatus: LotStatus) => {
          const { lotsService, lots, history } = buildLotsHarness();
          const tenantId = randomUUID();
          const clientId = randomUUID();
          const lotId = randomUUID();

          lots.push({
            id: lotId,
            tenantId,
            clientId,
            status: currentStatus,
            blocked: false,
            version: 0,
            deliveredPending: false,
          });

          const principal = adminPrincipal(tenantId);
          const input = { targetStatus, baseVersion: 0 };

          const currentIdx = LOT_STATUS_ORDER.indexOf(currentStatus);
          const targetIdx = LOT_STATUS_ORDER.indexOf(targetStatus);
          const isForwardByOne = targetIdx === currentIdx + 1;
          const isBackward = targetIdx < currentIdx;

          if (isForwardByOne) {
            // Accepted: advances exactly one step and appends history.
            const result = await lotsService.transition(principal, lotId, input);
            expect(result.fromStatus).toBe(currentStatus);
            expect(result.toStatus).toBe(targetStatus);
            expect(lots[0].status).toBe(targetStatus);
            return;
          }

          if (isBackward) {
            // Backward is valid for Admin with a reason; skip this case since
            // we are testing the forward rule only. Just confirm it doesn't throw
            // INVALID_TRANSITION (it may throw VALIDATION_FAILED for missing reason).
            try {
              await lotsService.transition(principal, lotId, input);
            } catch (err) {
              const appErr = err as AppException;
              // Backward without reason → VALIDATION_FAILED, not INVALID_TRANSITION.
              expect(appErr.code).not.toBe('INVALID_TRANSITION');
            }
            return;
          }

          // Same status or forward skip: INVALID_TRANSITION, current status retained.
          let thrown: unknown;
          try {
            await lotsService.transition(principal, lotId, input);
          } catch (err) {
            thrown = err;
          }
          expect(thrown).toBeInstanceOf(AppException);
          expect((thrown as AppException).code).toBe('INVALID_TRANSITION');
          expect(lots[0].status).toBe(currentStatus);
        },
      ),
      { numRuns: 200 },
    );
  });
});
