import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  countCellKey,
  countLineWithQtySchema,
  discrepancyLineSchema,
  defectLineSchema,
  missingDefectFields,
  stage2ResultSchema,
  stage2SubmissionSchema,
  taggingLotViewSchema,
  taggingQueueItemSchema,
  unclassifiedDifferenceKeys,
  type Stage2Result,
  type Stage2Submission,
  type TaggingLotView,
  type TaggingQueueItem,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { DiscrepancyRecordedEvent } from '../../common/events/domain-events';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { OutboxService } from '../outbox/outbox.service';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { CountEntriesService } from './count-entries.service';
import { assertStageSubmittable, workflowState } from './count-stage.machine';

/**
 * Service-boundary submission schema: structure is validated by the shared
 * schema, but defect completeness (kind + photo) is enforced HERE with
 * field-level detail (Req 9.4) instead of being swallowed by a generic schema
 * failure, so the Tagger keeps their entered values to fix the missing field.
 */
const relaxedStage2SubmissionSchema = stage2SubmissionSchema.extend({
  lines: z.array(countLineWithQtySchema).min(1),
  discrepancies: z.array(discrepancyLineSchema).default([]),
  defects: z
    .array(defectLineSchema.extend({ photoMediaId: z.string().optional() }))
    .default([]),
});

/** Lot shape selected to build the Tagger view / Stage 2 result. */
const LOT_STAGE2_SELECT = {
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
    },
  },
} satisfies Prisma.LotSelect;

type LotStage2Row = Prisma.LotGetPayload<{ select: typeof LOT_STAGE2_SELECT }>;

/**
 * Stage 2 tagging service (Requirement 9, 12.6). Drives the Tagger incoming
 * queue and the recount flow at the plant:
 *
 *  - {@link queue} lists lots awaiting tagging (`status = COLLECTED`, Req 9.1).
 *  - {@link view} shows each item's Stage 1 expected value alongside the actual
 *    recorded Stage 2 count (Req 9.2, 9.6).
 *  - {@link submit} records the recount as normalized `CountEntry` rows rolled
 *    up onto `LotItem.stage2Count` (reusing {@link CountEntriesService}; Req
 *    12.6 re-submission chaining via `supersededById`), enforcing:
 *      • stage-order — Stage 1 must be complete (Req 12.1, 12.2);
 *      • mandatory classification of any per-item difference (Req 9.3);
 *      • defect flags carry a DefectKind + photo (Req 9.4);
 *      • on acceptance with NO discrepancy → transition COLLECTED → TAGGED
 *        (Req 9.5); with a discrepancy → keep COLLECTED, set `blocked`, and
 *        write an Admin_Alert to the transactional outbox in the SAME tx,
 *        withholding the TAGGED transition until Admin acknowledges (Req 9.7,
 *        12.3).
 */
@Injectable()
export class Stage2TaggingService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
    private readonly countEntries: CountEntriesService,
    private readonly outbox: OutboxService,
    private readonly events: EventEmitter2,
  ) {}

  /** Tagger incoming queue: lots awaiting tagging (status COLLECTED — Req 9.1). */
  async queue(principal: AuthPrincipal | undefined): Promise<TaggingQueueItem[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'STAGE_2_COUNT');

    return this.context.runInContext(ctx, async (tx) => {
      const lots = await tx.lot.findMany({
        where: { status: 'COLLECTED', deletedAt: null },
        select: {
          id: true,
          clientId: true,
          status: true,
          blocked: true,
          stage1At: true,
          items: { where: { deletedAt: null }, select: { id: true } },
        },
        orderBy: { stage1At: 'asc' },
      });
      return lots.map((lot) =>
        taggingQueueItemSchema.parse({
          lotId: lot.id,
          clientId: lot.clientId,
          status: lot.status,
          blocked: lot.blocked,
          stage1At: lot.stage1At ? lot.stage1At.toISOString() : null,
          itemCount: lot.items.length,
        }),
      );
    });
  }

  /** Expected (Stage 1) vs actual (Stage 2) view for a lot (Req 9.2, 9.6). */
  async view(
    principal: AuthPrincipal | undefined,
    lotId: string,
  ): Promise<TaggingLotView> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'STAGE_2_COUNT');

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: LOT_STAGE2_SELECT,
      });
      if (!lot) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target lot does not exist in the authorized scope.',
        });
      }
      return taggingLotViewSchema.parse({
        lotId: lot.id,
        clientId: lot.clientId,
        status: lot.status,
        blocked: lot.blocked,
        version: lot.version,
        items: lot.items.map((item) => ({
          itemTypeId: item.itemTypeId,
          bagId: item.bagId ?? null,
          expected: item.stage1Count ?? 0,
          stage2Count: item.stage2Count ?? null,
        })),
      });
    });
  }

  /** Record a Stage 2 tagging count for a lot (Req 9.*, 12.6). */
  async submit(
    principal: AuthPrincipal | undefined,
    lotId: string,
    input: Stage2Submission,
  ): Promise<Stage2Result> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'STAGE_2_COUNT');
    const userId = (principal as AuthPrincipal).userId;

    const data = relaxedStage2SubmissionSchema.parse(input);
    if (data.discrepancies.length > 0) {
      this.rbac.assertCan(ctx.role, 'DISCREPANCY_CLASSIFY');
    }
    if (data.defects.length > 0) {
      this.rbac.assertCan(ctx.role, 'DEFECT_FLAG');
    }

    // Req 9.4: every defect flag must carry a DefectKind + an attached photo;
    // reject WITHOUT discarding entered values (field-level detail).
    this.assertDefectsComplete(data.defects);

    return this.context.runInContext(ctx, async (tx) => {
      const lot = await tx.lot.findUnique({
        where: { id: lotId },
        select: LOT_STAGE2_SELECT,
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
      if (replay) return this.toResult(lot, this.lotHasDiscrepancy(lot), true);

      // Optimistic concurrency: reject a stale base version (Req 16.7, 16.8).
      if (data.baseVersion !== lot.version) {
        throw new AppException('SYNC_VERSION_CONFLICT', {
          detail: 'The lot changed since this tagging count was prepared.',
        });
      }

      // Stage-order + discrepancy-block enforcement (Req 12.1-12.4) — BEFORE any
      // persistence so a rejected submission writes nothing.
      const itemIds = lot.items.map((i) => i.id);
      const recorded = await tx.countEntry.findMany({
        where: { lotItemId: { in: itemIds }, supersededById: null },
        select: { stage: true },
      });
      assertStageSubmittable(
        'STAGE_2',
        workflowState(
          recorded.map((r) => r.stage),
          lot.blocked,
        ),
      );

      // Map each submitted line to its existing LotItem by (itemTypeId, bagId)
      // and assemble the Stage 1 expected values for difference classification.
      const cellToItem = new Map<string, { id: string; stage1: number }>();
      for (const item of lot.items) {
        cellToItem.set(countCellKey(item.itemTypeId, item.bagId), {
          id: item.id,
          stage1: item.stage1Count ?? 0,
        });
      }
      const expectedByCell: Record<string, number> = {};
      for (const item of lot.items) {
        expectedByCell[countCellKey(item.itemTypeId, item.bagId)] =
          item.stage1Count ?? 0;
      }

      // Every recount line must address an item counted at Stage 1.
      const unknownLineFields: Record<string, string[]> = {};
      data.lines.forEach((line, i) => {
        if (!cellToItem.has(countCellKey(line.itemTypeId, line.bagId))) {
          unknownLineFields[`lines.${i}`] = [
            'No matching Stage 1 item for this (itemType, bag)',
          ];
        }
      });
      if (Object.keys(unknownLineFields).length > 0) {
        throw new AppException('VALIDATION_FAILED', {
          detail: 'A recount line does not match any Stage 1 lot item.',
          errors: unknownLineFields,
        });
      }

      // Req 9.3: any per-item difference from the Stage 1 expected value must be
      // classified Missing/Extra/Unknown/Found; otherwise reject and retain.
      const unclassified = unclassifiedDifferenceKeys(
        data.lines,
        expectedByCell,
        data.discrepancies,
      );
      if (unclassified.length > 0) {
        const errors: Record<string, string[]> = {};
        data.lines.forEach((line, i) => {
          if (unclassified.includes(countCellKey(line.itemTypeId, line.bagId))) {
            errors[`lines.${i}`] = [
              'This difference from the Stage 1 count must be classified (Missing/Extra/Unknown/Found)',
            ];
          }
        });
        throw new AppException('VALIDATION_FAILED', {
          detail:
            'Each per-item difference between the tagging count and the pickup count must be classified.',
          errors,
        });
      }

      // Persist Stage 2 counts as normalized CountEntry rows + LotItem roll-up
      // (re-submission chaining via supersededById — Req 12.6).
      const entries = data.lines.map((line, i) => ({
        lotItemId: cellToItem.get(countCellKey(line.itemTypeId, line.bagId))!.id,
        quantity: line.quantity,
        idempotencyKey: this.entryKey(data.idempotencyKey, i),
      }));
      await this.countEntries.recordStage(tx, {
        tenantId: ctx.tenantId,
        clientId: lot.clientId,
        stage: 'STAGE_2',
        recordedByUserId: userId,
        recordedAt: new Date(data.recordedAt),
        entries,
      });

      // Persist classified discrepancies + flagged defects.
      let firstDiscrepancyId: string | null = null;
      for (const d of data.discrepancies) {
        const row = await tx.discrepancy.create({
          data: {
            tenantId: ctx.tenantId,
            clientId: lot.clientId,
            lotId: lot.id,
            bagId: d.bagId ?? null,
            itemTypeId: d.itemTypeId,
            stage: 'STAGE_2',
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

      const hasDiscrepancy = data.discrepancies.length > 0;

      if (!hasDiscrepancy) {
        // Req 9.5: no discrepancy → advance COLLECTED → TAGGED + append history.
        await tx.lot.update({
          where: { id: lot.id },
          data: { status: 'TAGGED', version: { increment: 1 } },
        });
        await tx.lotStatusHistory.create({
          data: {
            tenantId: ctx.tenantId,
            clientId: lot.clientId,
            lotId: lot.id,
            fromStatus: 'COLLECTED',
            toStatus: 'TAGGED',
            actingUserId: userId,
          },
        });
      } else {
        // Req 9.7 / 12.3: discrepancy → keep COLLECTED, block, and raise an
        // Admin_Alert via the transactional outbox in the SAME transaction so
        // the alert commits iff the discrepancy commits (Req 25.1). The TAGGED
        // transition is withheld until Admin acknowledges (ack endpoint: 19.4).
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
            stage: 'STAGE_2',
            kinds: data.discrepancies.map((d) => d.kind),
          },
        });
        // In-process domain event (synchronous; no external broker — Req 25.1).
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

      const refreshed = await tx.lot.findUnique({
        where: { id: lot.id },
        select: LOT_STAGE2_SELECT,
      });
      return this.toResult(refreshed as LotStage2Row, hasDiscrepancy, false);
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /** Stable per-(submission, line) CountEntry idempotency key for Stage 2. */
  private entryKey(idempotencyKey: string, index: number): string {
    return `${idempotencyKey}:s2:${index}`;
  }

  /** Reject any defect missing its DefectKind or attached photo (Req 9.4). */
  private assertDefectsComplete(
    defects: { kind?: unknown; photoMediaId?: unknown }[],
  ): void {
    const errors: Record<string, string[]> = {};
    defects.forEach((defect, i) => {
      const missing = missingDefectFields(defect);
      if (missing.length > 0) {
        errors[`defects.${i}`] = missing.map((field) =>
          field === 'photoMediaId'
            ? 'A photo is required to flag a defect'
            : 'A defect classification is required',
        );
      }
    });
    if (Object.keys(errors).length > 0) {
      throw new AppException('VALIDATION_FAILED', {
        detail: 'Each flagged defect requires a classification and a photo.',
        errors,
      });
    }
  }

  /** Does a refreshed lot carry the discrepancy block (for replay results)? */
  private lotHasDiscrepancy(lot: LotStage2Row): boolean {
    return lot.blocked && lot.status === 'COLLECTED';
  }

  /** Build the API result from a selected lot row (with per-item roll-up). */
  private toResult(
    lot: LotStage2Row,
    hasDiscrepancy: boolean,
    deduped: boolean,
  ): Stage2Result {
    const items = lot.items.map((item) => ({
      itemTypeId: item.itemTypeId,
      bagId: item.bagId ?? null,
      stage2Count: item.stage2Count ?? 0,
    }));
    const grandTotal = items.reduce((sum, item) => sum + item.stage2Count, 0);
    return stage2ResultSchema.parse({
      lotId: lot.id,
      clientId: lot.clientId,
      status: lot.status,
      blocked: lot.blocked,
      version: lot.version,
      grandTotal,
      items,
      hasDiscrepancy,
      deduped,
    });
  }
}
