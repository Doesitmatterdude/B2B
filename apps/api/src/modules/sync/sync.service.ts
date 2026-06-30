import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  syncEntrySchema,
  type SyncCreateLotEntry,
  type SyncEntry,
  type SyncResult,
  type SyncUpdateLotEntry,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { Stage1PickupService } from '../counts/stage1-pickup.service';

/** Lot fields selected to resolve an optimistic-concurrency update. */
const LOT_VERSION_SELECT = {
  id: true,
  clientId: true,
  status: true,
  version: true,
} satisfies Prisma.LotSelect;

/**
 * The outcome of applying one offline entry, plus whether a NEW record was
 * created (so the controller can answer `201 Created` vs `200 OK` — design
 * Offline Sync sequence).
 */
export interface SyncApplyResult {
  result: SyncResult;
  /** True when this application created a new record (HTTP 201), false on replay/update (HTTP 200). */
  created: boolean;
}

/**
 * Offline synchronization service (Requirement 16). It applies a single
 * synchronized entry coming from the worker PWA's offline count queue and is the
 * server half of the design "Offline Sync" flow.
 *
 * It REUSES the Stage 1 pickup path for `CREATE_LOT` entries (so an offline
 * pickup syncs through exactly the same validated, idempotent code as an online
 * one — Req 8.9, 16.3, 16.4) and is forward-compatible with Stage 4 via the
 * `UPDATE_LOT` versioned-mutation path.
 *
 * Outcomes (design Offline Sync sequence):
 *  - first apply of a create        -> `201` `APPLIED`
 *  - replay of an already-applied key -> `200` `REPLAYED` (idempotent — Req 16.3, 16.4)
 *  - versioned update, base matches  -> `200` `APPLIED`, server `version` incremented (Req 16.7)
 *  - base version != server version  -> `409 SYNC_VERSION_CONFLICT`, server state retained (Req 16.8)
 *  - target changed/absent           -> `409 SYNC_CONFLICT`, server state retained (Req 16.5)
 *
 * Transient persistence failures propagate as `5xx`, so the client retries the
 * same idempotency key (bounded to 5 attempts — Req 16.6).
 */
@Injectable()
export class SyncService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
    private readonly stage1: Stage1PickupService,
  ) {}

  /** Apply one synchronized offline entry, returning its outcome (Req 16.3-16.8). */
  async apply(
    principal: AuthPrincipal | undefined,
    entry: SyncEntry,
  ): Promise<SyncApplyResult> {
    const parsed = syncEntrySchema.parse(entry);
    if (parsed.op === 'CREATE_LOT') {
      return this.applyCreate(principal, parsed);
    }
    return this.applyUpdate(principal, parsed);
  }

  // ── CREATE_LOT (offline Stage 1 pickup) ──────────────────────────────────────

  /**
   * Apply an offline Stage 1 pickup by delegating to {@link Stage1PickupService},
   * which dedupes by `(tenantId, idempotencyKey)`. A first application creates the
   * lot (`APPLIED`, 201); a replay returns the existing lot unchanged
   * (`REPLAYED`, 200) — the idempotence property (Req 8.9, 16.3, 16.4).
   */
  private async applyCreate(
    principal: AuthPrincipal | undefined,
    entry: SyncCreateLotEntry,
  ): Promise<SyncApplyResult> {
    const lot = await this.stage1.submit(principal, entry.submission);
    return {
      created: !lot.deduped,
      result: {
        idempotencyKey: entry.submission.idempotencyKey,
        outcome: lot.deduped ? 'REPLAYED' : 'APPLIED',
        lotId: lot.lotId,
        version: lot.version,
        status: lot.status,
      },
    };
  }

  // ── UPDATE_LOT (versioned mutation, optimistic concurrency) ──────────────────

  /**
   * Apply a versioned mutation to an existing lot using optimistic concurrency
   * (Req 16.7, 16.8). The update is guarded by `where: { version: baseVersion }`
   * so it succeeds only when the captured base version still matches the current
   * server version; on success the `version` token is incremented. A mismatch is
   * rejected with `SYNC_VERSION_CONFLICT` and the server state is retained; a
   * missing/out-of-scope target is rejected with `SYNC_CONFLICT`.
   */
  private async applyUpdate(
    principal: AuthPrincipal | undefined,
    entry: SyncUpdateLotEntry,
  ): Promise<SyncApplyResult> {
    const ctx = this.tenancy.resolveContext(principal);
    // A versioned re-count/delivery mutation is a count operation; gate it on the
    // same authority used for offline field writes (Stage 1 worker).
    this.rbac.assertCan(ctx.role, 'STAGE_1_COUNT');

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: entry.lotId },
        select: LOT_VERSION_SELECT,
      });
      // Target absent or outside the authorized scope (RLS-filtered): the server
      // state has changed relative to the offline entry — surface a conflict.
      if (!lot) {
        throw new AppException('SYNC_CONFLICT', {
          detail: 'Target record no longer exists in the authorized scope.',
        });
      }
      this.tenancy.assertClientInScope(ctx, lot.clientId);

      const data: Prisma.LotUpdateManyMutationInput = {
        version: { increment: 1 },
      };
      if (entry.deliveredPending !== undefined) {
        data.deliveredPending = entry.deliveredPending;
      }
      if (entry.blocked !== undefined) {
        data.blocked = entry.blocked;
      }

      // Optimistic-concurrency guard: only the row whose version still equals the
      // captured base version is updated (Req 16.7).
      const updated = await tx.lot.updateMany({
        where: { id: entry.lotId, version: entry.baseVersion },
        data,
      });

      if (updated.count === 0) {
        // The row exists but its version moved on: reject as a version conflict
        // and retain the existing server state (Req 16.8).
        throw new AppException('SYNC_VERSION_CONFLICT', {
          detail:
            'The captured base version does not match the current server version.',
        });
      }

      const after = await tx.lot.findUnique({
        where: { id: entry.lotId },
        select: LOT_VERSION_SELECT,
      });
      const current = after ?? lot;
      return {
        created: false,
        result: {
          idempotencyKey: entry.idempotencyKey,
          outcome: 'APPLIED',
          lotId: current.id,
          version: current.version,
          status: current.status,
        },
      };
    });
  }
}
