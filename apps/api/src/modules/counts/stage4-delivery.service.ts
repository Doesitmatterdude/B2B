import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  countCellKey,
  deliveryLotViewSchema,
  pendingItemSummarySchema,
  resolvePendingResultSchema,
  stage4ResultSchema,
  stage4SubmissionSchema,
  unclassifiedShortfallKeys,
  type DeliveryLotView,
  type PendingItemSummary,
  type ResolvePendingResult,
  type Role,
  type Stage4Result,
  type Stage4Submission,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { CountEntriesService } from './count-entries.service';
import { assertStageSubmittable, workflowState } from './count-stage.machine';

/** Roles permitted to resolve a lot's pending Missing/Deferred items (Req 11.7). */
const PENDING_RESOLVE_ROLES: ReadonlySet<Role> = new Set<Role>([
  'ADMIN',
  'DELIVERY_BOY',
]);

/** Lot shape selected to build the delivery view / Stage 4 result. */
const LOT_STAGE4_SELECT = {
  id: true,
  clientId: true,
  status: true,
  blocked: true,
  version: true,
  deliveredPending: true,
  items: {
    where: { deletedAt: null },
    select: {
      id: true,
      itemTypeId: true,
      bagId: true,
      stage3Count: true,
      stage4Count: true,
    },
  },
} satisfies Prisma.LotSelect;

type LotStage4Row = Prisma.LotGetPayload<{ select: typeof LOT_STAGE4_SELECT }>;

/**
 * Stage 4 delivery service (Requirement 11, 12.6, 13.5). Drives the
 * Delivery_Boy's return-count flow at the client location and the
 * DELIVERED-with-pending tracker:
 *
 *  - {@link view} pre-fills each per-item Stage 3 reference as a read-only value
 *    (Req 11.1) so the worker counts returned items against what was packed.
 *  - {@link submit} records the delivery recount as normalized `CountEntry` rows
 *    rolled up onto `LotItem.stage4Count` (reusing {@link CountEntriesService};
 *    Req 12.6), enforcing:
 *      • stage-order — Stage 3 must be complete + no discrepancy block
 *        (Req 12.1-12.4);
 *      • GPS + client signature captured, else `GPS_REQUIRED` /
 *        `SIGNATURE_REQUIRED` with the entered counts retained (Req 11.2, 11.3);
 *      • every per-item shortfall (Stage 4 below the Stage 3 reference)
 *        classified as Missing or Deferred before the submission completes
 *        (Req 11.4);
 *    then transitions the lot to DELIVERED when every item matches its reference
 *    (Req 11.5), or to DELIVERED-with-pending (status DELIVERED + the
 *    `deliveredPending` flag) creating one `PendingItem` per classification when
 *    any item is short (Req 11.6).
 *  - {@link listPending} / {@link resolvePending} drive the pending-items
 *    tracker: resolving the LAST outstanding Missing/Deferred item transitions
 *    the lot to COMPLETED (Req 11.7); until then COMPLETED is blocked (Req 13.5).
 *
 * Enforcement layering mirrors the other stage services: the route guard gates
 * `@Roles('DELIVERY_BOY')`, this service re-checks `STAGE_4_COUNT`, and Postgres
 * RLS scopes every read/write to the request's tenant + client.
 */
@Injectable()
export class Stage4DeliveryService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
    private readonly countEntries: CountEntriesService,
  ) {}

  /** Read-only Stage 3 reference view for the delivery form (Req 11.1). */
  async view(
    principal: AuthPrincipal | undefined,
    lotId: string,
  ): Promise<DeliveryLotView> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'STAGE_4_COUNT');

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: LOT_STAGE4_SELECT,
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }
      return deliveryLotViewSchema.parse({
        lotId: lot.id,
        clientId: lot.clientId,
        status: lot.status,
        blocked: lot.blocked,
        version: lot.version,
        deliveredPending: lot.deliveredPending,
        items: lot.items.map((item) => ({
          itemTypeId: item.itemTypeId,
          bagId: item.bagId ?? null,
          stage3Reference: item.stage3Count ?? 0,
        })),
      });
    });
  }

  /** Record a Stage 4 delivery count for a lot (Req 11.*, 12.6). */
  async submit(
    principal: AuthPrincipal | undefined,
    lotId: string,
    input: Stage4Submission,
  ): Promise<Stage4Result> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'STAGE_4_COUNT');
    const userId = (principal as AuthPrincipal).userId;

    const data = stage4SubmissionSchema.parse(input);

    // Req 11.3: GPS + a client digital signature are mandatory; reject WITHOUT
    // discarding the entered counts (the client retains its payload to re-submit).
    if (!data.gps) {
      throw new AppException('GPS_REQUIRED', {
        detail: 'A GPS location is required to submit a delivery count.',
        errors: { gps: ['A GPS location is required'] },
      });
    }
    if (!data.signatureMediaId) {
      throw new AppException('SIGNATURE_REQUIRED', {
        detail: 'A client digital signature is required to submit a delivery count.',
        errors: { signatureMediaId: ['A client digital signature is required'] },
      });
    }
    const gps = data.gps;
    const signatureMediaId = data.signatureMediaId;

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: LOT_STAGE4_SELECT,
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }

      // Idempotent replay: an already-applied submission returns current state.
      const replay = await tx.countEntry.findFirst({
        where: { idempotencyKey: this.entryKey(data.idempotencyKey, 0) },
        select: { id: true },
      });
      if (replay) {
        const pending = await this.loadPending(tx, lot.id);
        return this.toResult(lot, pending, true);
      }

      // Optimistic concurrency: reject a stale base version (Req 16.7, 16.8).
      if (data.baseVersion !== lot.version) {
        throw new AppException('SYNC_VERSION_CONFLICT', {
          detail: 'The lot changed since this delivery count was prepared.',
        });
      }

      // Stage-order + discrepancy-block enforcement (Req 12.1-12.4) BEFORE any
      // persistence so a rejected submission writes nothing.
      const itemIds = lot.items.map((i) => i.id);
      const recorded = await tx.countEntry.findMany({
        where: { lotItemId: { in: itemIds }, supersededById: null },
        select: { stage: true },
      });
      assertStageSubmittable(
        'STAGE_4',
        workflowState(
          recorded.map((r) => r.stage),
          lot.blocked,
        ),
      );

      // Map each submitted line to its existing LotItem by (itemTypeId, bagId)
      // and assemble the read-only Stage 3 reference per cell (Req 11.1).
      const cellToItem = new Map<string, { id: string; reference: number }>();
      for (const item of lot.items) {
        cellToItem.set(countCellKey(item.itemTypeId, item.bagId), {
          id: item.id,
          reference: item.stage3Count ?? 0,
        });
      }
      const unknownLineFields: Record<string, string[]> = {};
      data.lines.forEach((line, i) => {
        if (!cellToItem.has(countCellKey(line.itemTypeId, line.bagId))) {
          unknownLineFields[`lines.${i}`] = [
            'No matching lot item for this (itemType, bag)',
          ];
        }
      });
      if (Object.keys(unknownLineFields).length > 0) {
        throw new AppException('VALIDATION_FAILED', {
          detail: 'A delivery line does not match any lot item.',
          errors: unknownLineFields,
        });
      }

      // Req 11.4: every per-item shortfall (Stage 4 < Stage 3 reference) must be
      // fully classified as Missing or Deferred; otherwise reject and retain.
      const referenceByCell: Record<string, number> = {};
      for (const [key, value] of cellToItem) referenceByCell[key] = value.reference;
      const unclassified = unclassifiedShortfallKeys(
        data.lines,
        referenceByCell,
        data.pendingItems,
      );
      if (unclassified.length > 0) {
        const errors: Record<string, string[]> = {};
        data.lines.forEach((line, i) => {
          if (unclassified.includes(countCellKey(line.itemTypeId, line.bagId))) {
            errors[`lines.${i}`] = [
              'Each shortfall below the Stage 3 reference must be classified Missing or Deferred',
            ];
          }
        });
        throw new AppException('VALIDATION_FAILED', {
          detail:
            'Each per-item shortfall at delivery must be classified as Missing or Deferred.',
          errors,
        });
      }

      // Persist Stage 4 counts as normalized CountEntry rows + LotItem roll-up
      // (re-submission chaining via supersededById — Req 12.6).
      const entries = data.lines.map((line, i) => ({
        lotItemId: cellToItem.get(countCellKey(line.itemTypeId, line.bagId))!.id,
        quantity: line.quantity,
        idempotencyKey: this.entryKey(data.idempotencyKey, i),
      }));
      await this.countEntries.recordStage(tx, {
        tenantId: ctx.tenantId,
        clientId: lot.clientId,
        stage: 'STAGE_4',
        recordedByUserId: userId,
        recordedAt: new Date(data.recordedAt),
        entries,
      });

      // Persist the client digital signature with the captured GPS (Req 11.2).
      await tx.signature.create({
        data: {
          tenantId: ctx.tenantId,
          clientId: lot.clientId,
          lotId: lot.id,
          stage: 'STAGE_4',
          mediaFileId: signatureMediaId,
          gpsLat: gps.lat,
          gpsLng: gps.lng,
        },
      });

      // Create one PendingItem per Missing/Deferred classification (Req 11.6).
      for (const pending of data.pendingItems) {
        await tx.pendingItem.create({
          data: {
            id: randomUUID(),
            tenantId: ctx.tenantId,
            clientId: lot.clientId,
            lotId: lot.id,
            bagId: pending.bagId ?? null,
            itemTypeId: pending.itemTypeId,
            kind: pending.kind,
            quantity: pending.quantity,
            resolved: false,
          },
        });
      }

      const hasPending = data.pendingItems.length > 0;

      // Req 11.5 / 11.6: transition to DELIVERED; set deliveredPending when any
      // item is Missing/Deferred (DELIVERED-with-pending). Append history.
      await tx.lot.update({
        where: { id: lot.id },
        data: {
          status: 'DELIVERED',
          deliveredPending: hasPending,
          version: { increment: 1 },
        },
      });
      await tx.lotStatusHistory.create({
        data: {
          tenantId: ctx.tenantId,
          clientId: lot.clientId,
          lotId: lot.id,
          fromStatus: lot.status,
          toStatus: 'DELIVERED',
          actingUserId: userId,
        },
      });

      const refreshed = (await tx.lot.findUnique({
        where: { id: lot.id },
        select: LOT_STAGE4_SELECT,
      })) as LotStage4Row;
      const pending = await this.loadPending(tx, lot.id);
      return this.toResult(refreshed, pending, false);
    });
  }

  /** List a lot's pending Missing/Deferred items (Req 11.6). */
  async listPending(
    principal: AuthPrincipal | undefined,
    lotId: string,
  ): Promise<PendingItemSummary[]> {
    const ctx = this.tenancy.resolveContext(principal);
    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: { id: true },
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }
      return this.loadPending(tx, lotId);
    });
  }

  /**
   * Resolve a single pending Missing/Deferred item (Req 11.7). When this clears
   * the LAST outstanding pending item on a DELIVERED-with-pending lot, the lot
   * transitions DELIVERED -> COMPLETED (deliveredPending cleared, history
   * appended); otherwise the lot remains DELIVERED-with-pending.
   */
  async resolvePending(
    principal: AuthPrincipal | undefined,
    lotId: string,
    pendingItemId: string,
  ): Promise<ResolvePendingResult> {
    const ctx = this.tenancy.resolveContext(principal);

    // Only Admin (or the field Delivery_Boy completing a later delivery) may
    // resolve pending items.
    if (!PENDING_RESOLVE_ROLES.has(ctx.role)) {
      throw new AppException('FORBIDDEN_ROLE', {
        detail: `Role ${ctx.role} may not resolve pending delivery items.`,
      });
    }
    const userId = (principal as AuthPrincipal).userId;

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: {
          id: true,
          clientId: true,
          status: true,
          deliveredPending: true,
          version: true,
        },
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }

      const pendingItem = await tx.pendingItem.findFirst({
        where: { id: pendingItemId, lotId, deletedAt: null },
        select: { id: true, resolved: true },
      });
      if (!pendingItem) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target pending item does not exist for this lot.',
        });
      }

      if (!pendingItem.resolved) {
        await tx.pendingItem.update({
          where: { id: pendingItem.id },
          data: { resolved: true, resolvedAt: new Date() },
        });
      }

      // Req 11.7 / 13.5: COMPLETED only once ALL pending items are resolved.
      const unresolved = await tx.pendingItem.count({
        where: { lotId, resolved: false, deletedAt: null },
      });

      let completed = false;
      let version = lot.version;
      let status = lot.status;
      let deliveredPending = lot.deliveredPending;
      if (unresolved === 0 && lot.deliveredPending && lot.status === 'DELIVERED') {
        await tx.lot.update({
          where: { id: lot.id },
          data: {
            status: 'COMPLETED',
            deliveredPending: false,
            completedAt: new Date(),
            version: { increment: 1 },
          },
        });
        await tx.lotStatusHistory.create({
          data: {
            tenantId: ctx.tenantId,
            clientId: lot.clientId,
            lotId: lot.id,
            fromStatus: 'DELIVERED',
            toStatus: 'COMPLETED',
            actingUserId: userId,
          },
        });
        completed = true;
        version = lot.version + 1;
        status = 'COMPLETED';
        deliveredPending = false;
      }

      const pending = await this.loadPending(tx, lotId);
      return resolvePendingResultSchema.parse({
        lotId: lot.id,
        status,
        deliveredPending,
        version,
        pendingItems: pending,
        completed,
      });
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /** Stable per-(submission, line) CountEntry idempotency key for Stage 4. */
  private entryKey(idempotencyKey: string, index: number): string {
    return `${idempotencyKey}:s4:${index}`;
  }

  /** Load a lot's pending items as validated summaries. */
  private async loadPending(
    tx: Prisma.TransactionClient,
    lotId: string,
  ): Promise<PendingItemSummary[]> {
    const rows = await tx.pendingItem.findMany({
      where: { lotId, deletedAt: null },
      select: {
        id: true,
        itemTypeId: true,
        bagId: true,
        kind: true,
        quantity: true,
        resolved: true,
      },
    });
    return rows.map((row) =>
      pendingItemSummarySchema.parse({
        pendingItemId: row.id,
        itemTypeId: row.itemTypeId,
        bagId: row.bagId ?? null,
        kind: row.kind,
        quantity: row.quantity,
        resolved: row.resolved,
      }),
    );
  }

  /** Build the Stage 4 API result from a selected lot row + pending items. */
  private toResult(
    lot: LotStage4Row,
    pendingItems: PendingItemSummary[],
    deduped: boolean,
  ): Stage4Result {
    const items = lot.items.map((item) => ({
      itemTypeId: item.itemTypeId,
      bagId: item.bagId ?? null,
      stage4Count: item.stage4Count ?? 0,
    }));
    const grandTotal = items.reduce((sum, item) => sum + item.stage4Count, 0);
    return stage4ResultSchema.parse({
      lotId: lot.id,
      clientId: lot.clientId,
      status: lot.status,
      blocked: lot.blocked,
      version: lot.version,
      deliveredPending: lot.deliveredPending,
      grandTotal,
      items,
      pendingItems,
      deduped,
    });
  }
}
