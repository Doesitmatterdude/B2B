import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ackDiscrepancyResultSchema,
  lotBoardCardSchema,
  lotTransitionResultSchema,
  type AckDiscrepancyResult,
  type LotBoardCard,
  type LotStatus,
  type LotTransition,
  type LotTransitionResult,
  type Role,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { AuditService } from '../audit/audit.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { assertForwardByOne, isBackward, isForwardByOne } from './lot-lifecycle.machine';

/** Roles permitted to perform forward ops lifecycle transitions (task 18.2). */
const OPS_TRANSITION_ROLES: ReadonlySet<Role> = new Set<Role>([
  'ADMIN',
  'TAGGER',
  'PACKER',
  'DELIVERY_BOY',
]);

/** Lot shape selected for a transition. */
const LOT_TRANSITION_SELECT = {
  id: true,
  clientId: true,
  status: true,
  blocked: true,
  version: true,
  deliveredPending: true,
} satisfies Prisma.LotSelect;

/**
 * Lots service (Requirement 13). Provides the full lot lifecycle management:
 *
 *  - {@link transition} advances a lot by EXACTLY ONE status (forward-by-one —
 *    Req 13.1, 13.2), supports Admin-only backward override with a 10-500 char
 *    reason logged to the AuditLog (Req 13.3, 13.4), rejects COMPLETED while
 *    DELIVERED-with-pending has unresolved items (Req 13.5), and appends a
 *    `LotStatusHistory` row (from, to, acting user, UTC) on every accepted
 *    transition (Req 13.6).
 *  - {@link board} lists lots in a given status for the WASHED → DRYING →
 *    IRONED Kanban (Req 13.1).
 */
@Injectable()
export class LotsService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly audit: AuditService,
  ) {}

  /** List lots in a given lifecycle status for the wash-pipeline board. */
  async board(
    principal: AuthPrincipal | undefined,
    status?: LotStatus,
  ): Promise<LotBoardCard[]> {
    const ctx = this.tenancy.resolveContext(principal);
    return this.context.runInContext(ctx, async (tx) => {
      const lots = await tx.lot.findMany({
        where: { ...(status ? { status } : {}), deletedAt: null },
        select: {
          id: true,
          clientId: true,
          status: true,
          blocked: true,
          version: true,
          stage1At: true,
        },
        orderBy: { stage1At: 'asc' },
      });
      return lots.map((lot) =>
        lotBoardCardSchema.parse({
          lotId: lot.id,
          clientId: lot.clientId,
          status: lot.status,
          blocked: lot.blocked,
          version: lot.version,
          stage1At: lot.stage1At ? lot.stage1At.toISOString() : null,
        }),
      );
    });
  }

  /**
   * Transition a lot's lifecycle status (Req 13.1-13.6). Supports:
   *  - Forward-by-one (Req 13.1, 13.2) for plant roles + Admin + Delivery Boy.
   *  - Admin-only backward override requiring a reason 10-500 chars (Req 13.3,
   *    13.4), recorded in the AuditLog.
   *  - DELIVERED-with-pending blocks COMPLETED until all pending items are
   *    resolved (Req 13.5).
   *  - Discrepancy-block prevents forward advancement (Req 12.3).
   *  - Appends LotStatusHistory (from, to, user, UTC) on every accepted
   *    transition — forward or backward (Req 13.6).
   */
  async transition(
    principal: AuthPrincipal | undefined,
    lotId: string,
    input: LotTransition,
  ): Promise<LotTransitionResult> {
    const ctx = this.tenancy.resolveContext(principal);
    const userId = (principal as AuthPrincipal).userId;

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: LOT_TRANSITION_SELECT,
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }

      // Optimistic concurrency on the lot Version Token (Req 16.7, 16.8).
      if (input.baseVersion !== lot.version) {
        throw new AppException('SYNC_VERSION_CONFLICT', {
          detail: 'The lot changed since this transition was prepared.',
        });
      }

      const backward = isBackward(lot.status, input.targetStatus);

      if (backward) {
        // Req 13.4: only Admin may perform a backward override.
        if (ctx.role !== 'ADMIN') {
          throw new AppException('FORBIDDEN_ROLE', {
            detail: 'Only Admin may perform a backward status override.',
          });
        }
        // Req 13.3: backward override requires a reason of 10-500 characters.
        if (
          !input.overrideReason ||
          input.overrideReason.length < 10 ||
          input.overrideReason.length > 500
        ) {
          throw new AppException('VALIDATION_FAILED', {
            detail:
              'A backward override requires a reason of 10 to 500 characters.',
            errors: {
              overrideReason: ['Must be 10 to 500 characters'],
            },
          });
        }
      } else {
        // Forward transition: role gate — plant roles + Admin + Delivery Boy.
        if (!OPS_TRANSITION_ROLES.has(ctx.role)) {
          throw new AppException('FORBIDDEN_ROLE', {
            detail: `Role ${ctx.role} may not transition lot lifecycle status.`,
          });
        }

        // Req 12.3: a lot blocked by an unacknowledged discrepancy may not
        // advance its lifecycle status.
        if (lot.blocked) {
          throw new AppException('DISCREPANCY_BLOCK', {
            detail:
              'This lot has an unacknowledged discrepancy; it cannot advance until an Admin acknowledges it.',
          });
        }

        // Req 13.5: DELIVERED-with-pending blocks transition to COMPLETED until
        // all pending items are resolved.
        if (
          input.targetStatus === 'COMPLETED' &&
          lot.deliveredPending
        ) {
          const unresolvedCount = await tx.pendingItem.count({
            where: { lotId: lot.id, resolved: false, deletedAt: null },
          });
          if (unresolvedCount > 0) {
            throw new AppException('INVALID_TRANSITION', {
              detail:
                'Cannot transition to COMPLETED while unresolved pending items remain.',
              errors: {
                targetStatus: [
                  'Resolve all Missing/Deferred items before completing',
                ],
              },
            });
          }
        }

        // Req 13.1, 13.2: only a forward-by-one advance is permitted.
        assertForwardByOne(lot.status, input.targetStatus);
      }

      // Perform the status update + version bump.
      await tx.lot.update({
        where: { id: lot.id },
        data: { status: input.targetStatus, version: { increment: 1 } },
      });

      // Req 13.6: append a status-history row on every accepted transition
      // (forward AND backward).
      await tx.lotStatusHistory.create({
        data: {
          tenantId: ctx.tenantId,
          clientId: lot.clientId,
          lotId: lot.id,
          fromStatus: lot.status,
          toStatus: input.targetStatus,
          actingUserId: userId,
          ...(backward ? { overrideReason: input.overrideReason } : {}),
        },
      });

      // Req 13.3, 20.1: a backward override is recorded in the append-only
      // Audit_Log (acting user, OVERRIDE action, affected Lot, UTC). Written via
      // the AuditService within the same transaction so the audit row commits
      // atomically with the override.
      if (backward) {
        await this.audit.append(tx, {
          tenantId: ctx.tenantId,
          actingUserId: userId,
          action: 'OVERRIDE',
          entity: 'Lot',
          entityId: lot.id,
          metadata: {
            fromStatus: lot.status,
            toStatus: input.targetStatus,
            reason: input.overrideReason,
          },
        });
      }

      return lotTransitionResultSchema.parse({
        lotId: lot.id,
        fromStatus: lot.status,
        toStatus: input.targetStatus,
        version: lot.version + 1,
      });
    });
  }

  /**
   * Admin acknowledgement of a lot's discrepancy block (Req 12.5). Clears the
   * `blocked` flag so the lot may advance to its next stage; an unblocked lot is
   * a no-op. Admin-only — a non-Admin caller is rejected with `FORBIDDEN_ROLE`
   * (Req 12.5 is an Admin action). Bumps the lot Version Token so a stale client
   * view is detected on the subsequent transition (Req 16.7).
   */
  async acknowledgeDiscrepancy(
    principal: AuthPrincipal | undefined,
    lotId: string,
  ): Promise<AckDiscrepancyResult> {
    const ctx = this.tenancy.resolveContext(principal);

    // Req 12.5: only an Admin may acknowledge a discrepancy Admin_Alert.
    if (ctx.role !== 'ADMIN') {
      throw new AppException('FORBIDDEN_ROLE', {
        detail: `Role ${ctx.role} may not acknowledge a discrepancy.`,
      });
    }

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: { id: true, blocked: true, version: true },
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }

      // No-op when already unblocked: return current state without a version bump.
      if (!lot.blocked) {
        return ackDiscrepancyResultSchema.parse({
          lotId: lot.id,
          blocked: false,
          version: lot.version,
        });
      }

      await tx.lot.update({
        where: { id: lot.id },
        data: { blocked: false, version: { increment: 1 } },
      });

      return ackDiscrepancyResultSchema.parse({
        lotId: lot.id,
        blocked: false,
        version: lot.version + 1,
      });
    });
  }
}
