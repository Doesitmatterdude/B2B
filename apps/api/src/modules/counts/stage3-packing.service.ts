import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  countCellKey,
  countLineWithQtySchema,
  defectLineSchema,
  missingDefectFields,
  packerQueueItemSchema,
  packingReconciliationViewSchema,
  stage3DiscrepancyLineSchema,
  stage3ResultSchema,
  stage3SubmissionSchema,
  type PackerQueueItem,
  type PackingReconciliationView,
  type Stage3Result,
  type Stage3Submission,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import {
  DiscrepancyRecordedEvent,
  ShortfallDetectedEvent,
  Stage3RecordedEvent,
} from '../../common/events/domain-events';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { OutboxService } from '../outbox/outbox.service';
import { RbacService } from '../rbac/rbac.service';
import {
  ReconciliationService,
  type ReconcileLotItem,
} from '../reconciliation/reconciliation.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { CountEntriesService } from './count-entries.service';
import { assertStageSubmittable, workflowState } from './count-stage.machine';

/** Note cap for a Packer's missing/damaged flag (Req 10.7). */
const FLAG_NOTE_MAX = 500;

/**
 * Service-boundary submission schema: structure is validated by the shared
 * schema, but per-flag completeness (reason + note + photo) is enforced HERE
 * with field-level detail (Req 10.7, 10.8) so the Packer keeps their entered
 * values when a flag is incomplete.
 */
const relaxedStage3SubmissionSchema = stage3SubmissionSchema.extend({
  lines: z.array(countLineWithQtySchema).min(1),
  discrepancies: z.array(stage3DiscrepancyLineSchema).default([]),
  defects: z
    .array(defectLineSchema.extend({ photoMediaId: z.string().optional() }))
    .default([]),
});

/** Lot shape selected to build the reconciliation view / Stage 3 result. */
const LOT_STAGE3_SELECT = {
  id: true,
  clientId: true,
  status: true,
  blocked: true,
  version: true,
  stage1At: true,
  items: {
    where: { deletedAt: null },
    select: {
      id: true,
      itemTypeId: true,
      bagId: true,
      stage1Count: true,
      stage2Count: true,
      stage3Count: true,
    },
  },
} satisfies Prisma.LotSelect;

type LotStage3Row = Prisma.LotGetPayload<{ select: typeof LOT_STAGE3_SELECT }>;

/**
 * Stage 3 packing service (Requirement 10, 12.6). Drives the Packer queue, the
 * three-way reconciliation view, and the packing recount at the plant:
 *
 *  - {@link queue} lists lots awaiting packing (`status = IRONED`), Hotel-client
 *    lots first then all others, each group by earliest Stage 1 timestamp
 *    (Req 10.1).
 *  - {@link view} shows each item's Stage 1/2/3 counts side by side with the
 *    per-item net shortfall + stage-interval attribution, per-bag roll-up, and
 *    the resolved Shortfall_Threshold (Req 10.2-10.6).
 *  - {@link submit} records the packing recount as normalized `CountEntry` rows
 *    rolled up onto `LotItem.stage3Count` (reusing {@link CountEntriesService};
 *    Req 12.6), enforcing:
 *      • stage-order — Stage 2 must be complete (Req 12.1, 12.2);
 *      • discrepancy block — a blocked lot may not advance (Req 12.3, 12.4);
 *      • Missing/damaged flags carry a reason + note + photo (Req 10.7, 10.8);
 *    then reconciles the lot, auto-creates exactly one Investigation when the
 *    lot net shortfall exceeds the threshold (Req 10.6, via
 *    {@link ReconciliationService}), and — when no discrepancy is flagged —
 *    advances IRONED -> PACKED (Req 10.9). A discrepancy instead blocks the lot
 *    and raises an Admin_Alert through the transactional outbox in the SAME
 *    transaction (Req 12.3, 25.1).
 */
@Injectable()
export class Stage3PackingService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
    private readonly countEntries: CountEntriesService,
    private readonly reconciliation: ReconciliationService,
    private readonly outbox: OutboxService,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * Packer queue (Req 10.1): lots awaiting packing (status IRONED), ordered with
   * Hotel-client lots first and all other clients after, each group by earliest
   * Stage 1 timestamp.
   */
  async queue(principal: AuthPrincipal | undefined): Promise<PackerQueueItem[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'STAGE_3_COUNT');

    return this.context.runInContext(ctx, async (tx) => {
      const lots = await tx.lot.findMany({
        where: { status: 'IRONED', deletedAt: null },
        select: {
          id: true,
          clientId: true,
          blocked: true,
          status: true,
          stage1At: true,
          items: { where: { deletedAt: null }, select: { id: true } },
          client: { select: { clientType: true } },
        },
      });

      const rows = lots.map((lot) => ({
        lotId: lot.id,
        clientId: lot.clientId,
        clientType: lot.client.clientType,
        status: lot.status,
        blocked: lot.blocked,
        stage1At: lot.stage1At ? lot.stage1At.toISOString() : null,
        itemCount: lot.items.length,
        // Sort key: earliest Stage 1 first (nulls last).
        sortAt: lot.stage1At ? lot.stage1At.getTime() : Number.MAX_SAFE_INTEGER,
        hotel: lot.client.clientType === 'HOTEL' ? 0 : 1,
      }));

      // Hotel-client lots first (hotel=0), then earliest Stage 1 within group.
      rows.sort((a, b) => a.hotel - b.hotel || a.sortAt - b.sortAt);

      return rows.map((row) =>
        packerQueueItemSchema.parse({
          lotId: row.lotId,
          clientId: row.clientId,
          clientType: row.clientType,
          status: row.status,
          blocked: row.blocked,
          stage1At: row.stage1At,
          itemCount: row.itemCount,
        }),
      );
    });
  }

  /** Three-way reconciliation view for a lot (Req 10.2-10.6). */
  async view(
    principal: AuthPrincipal | undefined,
    lotId: string,
  ): Promise<PackingReconciliationView> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'RECONCILIATION');

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: LOT_STAGE3_SELECT,
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }

      const reconciliation = this.reconciliation.reconcile(
        this.toReconcileItems(lot),
      );
      const threshold = await this.reconciliation.resolveThreshold(
        tx,
        lot.clientId,
      );

      return this.toView(lot, reconciliation, threshold);
    });
  }

  /** Record a Stage 3 packing count for a lot (Req 10.*, 12.6). */
  async submit(
    principal: AuthPrincipal | undefined,
    lotId: string,
    input: Stage3Submission,
  ): Promise<Stage3Result> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'STAGE_3_COUNT');
    this.rbac.assertCan(ctx.role, 'RECONCILIATION');
    const userId = (principal as AuthPrincipal).userId;

    const data = relaxedStage3SubmissionSchema.parse(input);

    // Req 10.7, 10.8: a Packer's Missing/damaged flag REQUIRES a reason + a note
    // (<=500) + at least one photo; reject WITHOUT discarding entered values.
    this.assertFlagsComplete(data.discrepancies, data.defects);

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: LOT_STAGE3_SELECT,
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }

      // Idempotent replay: an already-applied submission returns current state
      // (a NEW key is a re-submission that supersedes — Req 12.6, 16.3).
      const replay = await tx.countEntry.findFirst({
        where: { idempotencyKey: this.entryKey(data.idempotencyKey, 0) },
        select: { id: true },
      });
      if (replay) {
        const reconciliation = this.reconciliation.reconcile(
          this.toReconcileItems(lot),
        );
        return this.toResult(
          lot,
          reconciliation.lotNetShortfall,
          this.lotHasDiscrepancy(lot),
          false,
          true,
        );
      }

      // Optimistic concurrency: reject a stale base version (Req 16.7, 16.8).
      if (data.baseVersion !== lot.version) {
        throw new AppException('SYNC_VERSION_CONFLICT', {
          detail: 'The lot changed since this packing count was prepared.',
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
        'STAGE_3',
        workflowState(
          recorded.map((r) => r.stage),
          lot.blocked,
        ),
      );

      // Map each submitted line to its existing LotItem by (itemTypeId, bagId).
      const cellToItem = new Map<string, string>();
      for (const item of lot.items) {
        cellToItem.set(countCellKey(item.itemTypeId, item.bagId), item.id);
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
          detail: 'A packing line does not match any lot item.',
          errors: unknownLineFields,
        });
      }

      // Persist Stage 3 counts as normalized CountEntry rows + LotItem roll-up
      // (re-submission chaining via supersededById — Req 12.6).
      const entries = data.lines.map((line, i) => ({
        lotItemId: cellToItem.get(countCellKey(line.itemTypeId, line.bagId))!,
        quantity: line.quantity,
        idempotencyKey: this.entryKey(data.idempotencyKey, i),
      }));
      await this.countEntries.recordStage(tx, {
        tenantId: ctx.tenantId,
        clientId: lot.clientId,
        stage: 'STAGE_3',
        recordedByUserId: userId,
        recordedAt: new Date(data.recordedAt),
        entries,
      });

      // Persist classified discrepancies + flagged defects at Stage 3.
      let firstDiscrepancyId: string | null = null;
      for (const d of data.discrepancies) {
        const row = await tx.discrepancy.create({
          data: {
            tenantId: ctx.tenantId,
            clientId: lot.clientId,
            lotId: lot.id,
            bagId: d.bagId ?? null,
            itemTypeId: d.itemTypeId,
            stage: 'STAGE_3',
            kind: d.kind,
            quantity: d.quantity,
            note: d.note ?? null,
          },
          select: { id: true },
        });
        firstDiscrepancyId ??= row.id;
      }
      for (const f of data.defects) {
        await tx.defect.create({
          data: {
            tenantId: ctx.tenantId,
            clientId: lot.clientId,
            lotId: lot.id,
            bagId: f.bagId ?? null,
            itemTypeId: f.itemTypeId,
            kind: f.kind,
            note: f.note ?? null,
            mediaFileId: f.photoMediaId as string,
          },
        });
      }

      // Reload the rolled-up items, then reconcile (Req 10.3-10.5).
      const refreshed = (await tx.lot.findUnique({
        where: { id: lot.id },
        select: LOT_STAGE3_SELECT,
      })) as LotStage3Row;
      const reconciliation = this.reconciliation.reconcile(
        this.toReconcileItems(refreshed),
      );

      // Req 10.6: auto-create exactly one Investigation (idempotent per lot) +
      // Admin_Alert when the lot net shortfall exceeds the resolved threshold.
      const threshold = await this.reconciliation.resolveThreshold(
        tx,
        lot.clientId,
      );
      const investigationCreated =
        await this.reconciliation.ensureShortfallInvestigation(tx, {
          tenantId: ctx.tenantId,
          clientId: lot.clientId,
          lotId: lot.id,
          reconciliation,
          threshold,
        });

      const hasDiscrepancy = data.discrepancies.length > 0;

      if (!hasDiscrepancy) {
        // Req 10.9: no discrepancy → advance IRONED → PACKED + append history.
        await tx.lot.update({
          where: { id: lot.id },
          data: { status: 'PACKED', version: { increment: 1 } },
        });
        await tx.lotStatusHistory.create({
          data: {
            tenantId: ctx.tenantId,
            clientId: lot.clientId,
            lotId: lot.id,
            fromStatus: lot.status,
            toStatus: 'PACKED',
            actingUserId: userId,
          },
        });
      } else {
        // Req 12.3: discrepancy → keep status, block, raise an Admin_Alert via
        // the transactional outbox in the SAME tx; withhold PACKED until ack.
        await tx.lot.update({
          where: { id: lot.id },
          data: { blocked: true, version: { increment: 1 } },
        });
        await this.outbox.write(tx, {
          tenantId: ctx.tenantId,
          type: 'DISCREPANCY_ALERT',
          payload: {
            lotId: lot.id,
            clientId: lot.clientId,
            stage: 'STAGE_3',
            kinds: data.discrepancies.map((d) => d.kind),
          },
        });
        this.events.emit(
          DiscrepancyRecordedEvent.eventName,
          new DiscrepancyRecordedEvent(
            ctx.tenantId,
            lot.clientId,
            lot.id,
            firstDiscrepancyId ?? lot.id,
            data.discrepancies[0]?.kind ?? 'UNKNOWN',
            new Date(data.recordedAt),
          ),
        );
      }

      // In-process domain events (synchronous; no external broker — Req 25.1).
      this.events.emit(
        Stage3RecordedEvent.eventName,
        new Stage3RecordedEvent(
          ctx.tenantId,
          lot.clientId,
          lot.id,
          reconciliation.lotNetShortfall,
          new Date(data.recordedAt),
        ),
      );
      if (investigationCreated) {
        this.events.emit(
          ShortfallDetectedEvent.eventName,
          new ShortfallDetectedEvent(
            ctx.tenantId,
            lot.clientId,
            lot.id,
            reconciliation.lotNetShortfall,
            threshold,
            new Date(data.recordedAt),
          ),
        );
      }

      const final = (await tx.lot.findUnique({
        where: { id: lot.id },
        select: LOT_STAGE3_SELECT,
      })) as LotStage3Row;
      return this.toResult(
        final,
        reconciliation.lotNetShortfall,
        hasDiscrepancy,
        investigationCreated,
        false,
      );
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /** Stable per-(submission, line) CountEntry idempotency key for Stage 3. */
  private entryKey(idempotencyKey: string, index: number): string {
    return `${idempotencyKey}:s3:${index}`;
  }

  /** Map a selected lot's items to {@link ReconcileLotItem} inputs. */
  private toReconcileItems(lot: LotStage3Row): ReconcileLotItem[] {
    return lot.items.map((item) => ({
      itemTypeId: item.itemTypeId,
      bagId: item.bagId ?? null,
      stage1Count: item.stage1Count ?? 0,
      stage2Count: item.stage2Count,
      stage3Count: item.stage3Count,
    }));
  }

  /**
   * Reject any Missing/damaged flag that lacks a reason, a note (<=500), or a
   * photo (Req 10.7, 10.8) — with field-level detail and entered values retained.
   */
  private assertFlagsComplete(
    discrepancies: {
      note?: unknown;
      photoMediaId?: unknown;
    }[],
    defects: { kind?: unknown; photoMediaId?: unknown; note?: unknown }[],
  ): void {
    const errors: Record<string, string[]> = {};

    discrepancies.forEach((d, i) => {
      const missing: string[] = [];
      if (typeof d.note !== 'string' || d.note.trim().length === 0) {
        missing.push('A note is required to flag a missing item');
      } else if (d.note.length > FLAG_NOTE_MAX) {
        missing.push('A note must be at most 500 characters');
      }
      if (typeof d.photoMediaId !== 'string' || d.photoMediaId.length === 0) {
        missing.push('A photo is required to flag a missing item');
      }
      if (missing.length > 0) errors[`discrepancies.${i}`] = missing;
    });

    defects.forEach((f, i) => {
      const missing: string[] = missingDefectFields(f).map((field) =>
        field === 'photoMediaId'
          ? 'A photo is required to flag a damaged item'
          : 'A defect classification is required',
      );
      if (typeof f.note !== 'string' || f.note.trim().length === 0) {
        missing.push('A note is required to flag a damaged item');
      } else if (f.note.length > FLAG_NOTE_MAX) {
        missing.push('A note must be at most 500 characters');
      }
      if (missing.length > 0) errors[`defects.${i}`] = missing;
    });

    if (Object.keys(errors).length > 0) {
      throw new AppException('VALIDATION_FAILED', {
        detail:
          'Each Missing or damaged flag requires a reason, a note (≤500 chars), and a photo.',
        errors,
      });
    }
  }

  /** Does a refreshed lot carry the discrepancy block (for replay results)? */
  private lotHasDiscrepancy(lot: LotStage3Row): boolean {
    return lot.blocked;
  }

  /** Build the reconciliation view payload from a selected lot row. */
  private toView(
    lot: LotStage3Row,
    reconciliation: ReturnType<ReconciliationService['reconcile']>,
    threshold: number,
  ): PackingReconciliationView {
    return packingReconciliationViewSchema.parse({
      lotId: lot.id,
      clientId: lot.clientId,
      status: lot.status,
      blocked: lot.blocked,
      version: lot.version,
      items: reconciliation.items.map((item) => ({
        itemTypeId: item.itemTypeId,
        bagId: item.bagId,
        stage1: item.stage1,
        stage2: item.stage2,
        stage3: item.stage3,
        netShortfall: item.netShortfall,
        pickupToTagging: item.pickupToTagging,
        taggingToPacking: item.taggingToPacking,
      })),
      lotNetShortfall: reconciliation.lotNetShortfall,
      pickupToTaggingTotal: reconciliation.pickupToTaggingTotal,
      taggingToPackingTotal: reconciliation.taggingToPackingTotal,
      perBag: reconciliation.perBag,
      shortfallThreshold: threshold,
      exceedsThreshold: reconciliation.lotNetShortfall > threshold,
    });
  }

  /** Build the API result from a selected lot row (with per-item roll-up). */
  private toResult(
    lot: LotStage3Row,
    netShortfall: number,
    hasDiscrepancy: boolean,
    investigationCreated: boolean,
    deduped: boolean,
  ): Stage3Result {
    const items = lot.items.map((item) => ({
      itemTypeId: item.itemTypeId,
      bagId: item.bagId ?? null,
      stage3Count: item.stage3Count ?? 0,
    }));
    const grandTotal = items.reduce((sum, item) => sum + item.stage3Count, 0);
    return stage3ResultSchema.parse({
      lotId: lot.id,
      clientId: lot.clientId,
      status: lot.status,
      blocked: lot.blocked,
      version: lot.version,
      grandTotal,
      items,
      netShortfall,
      hasDiscrepancy,
      investigationCreated,
      deduped,
    });
  }
}
