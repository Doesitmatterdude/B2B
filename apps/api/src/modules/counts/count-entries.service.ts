import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CountStage } from '@bls/shared';

/**
 * A single per-LotItem quantity to record for a stage. `idempotencyKey` makes
 * the underlying `CountEntry` row dedupe-safe under the unique
 * `(tenantId, idempotencyKey)` constraint (Req 16.3); callers derive a stable
 * per-(submission, lotItem, stage) key so a replay never double-inserts.
 */
export interface StageEntryInput {
  lotItemId: string;
  quantity: number;
  idempotencyKey: string;
}

/** Everything {@link CountEntriesService.recordStage} needs to record one stage. */
export interface RecordStageInput {
  tenantId: string;
  clientId: string;
  stage: CountStage;
  recordedByUserId: string;
  recordedAt: Date;
  entries: StageEntryInput[];
}

/** Maps a count stage to its denormalized roll-up column on `LotItem`. */
const STAGE_COLUMN: Record<CountStage, keyof Prisma.LotItemUpdateInput> = {
  STAGE_1: 'stage1Count',
  STAGE_2: 'stage2Count',
  STAGE_3: 'stage3Count',
  STAGE_4: 'stage4Count',
};

/**
 * Normalized count-entry writer + roll-up (design "Data Model Notes" >
 * CountEntry vs LotItem roll-up; Req 12.6).
 *
 * `CountEntry` rows are the append-only SOURCE OF TRUTH for every per-item,
 * per-stage count. The `stageNCount` columns on `LotItem` are a denormalized
 * READ OPTIMIZATION recomputed from the latest non-superseded entry. This
 * service owns BOTH writes so they stay consistent, and is deliberately
 * stage-agnostic so Stage 2/3/4 (M3/M4) reuse the exact same `recordStage(...)`
 * primitive — including re-submission chaining via `supersededById` (Req 12.6).
 *
 * It always operates inside the CALLER's `ContextService.runInContext`
 * transaction (the `tx` argument), so the entry/roll-up writes commit atomically
 * with the surrounding domain change and are tenant/client-isolated by RLS.
 */
@Injectable()
export class CountEntriesService {
  /**
   * Record one stage's per-item quantities: for each entry, supersede the prior
   * non-superseded `CountEntry` for that `(lotItem, stage)` (re-submission
   * chain — Req 12.6), insert the new entry, and roll the quantity up onto the
   * `LotItem.stageNCount` column while bumping the item's optimistic-concurrency
   * `version` token (Req 16.7).
   */
  async recordStage(
    tx: Prisma.TransactionClient,
    input: RecordStageInput,
  ): Promise<void> {
    const column = STAGE_COLUMN[input.stage];

    for (const entry of input.entries) {
      // Re-submission chaining: point the prior current entry at the new one so
      // history is preserved while the roll-up reflects the latest value.
      const prior = await tx.countEntry.findFirst({
        where: {
          lotItemId: entry.lotItemId,
          stage: input.stage,
          supersededById: null,
        },
        select: { id: true },
      });

      const created = await tx.countEntry.create({
        data: {
          id: randomUUID(),
          tenantId: input.tenantId,
          clientId: input.clientId,
          lotItemId: entry.lotItemId,
          stage: input.stage,
          quantity: entry.quantity,
          recordedByUserId: input.recordedByUserId,
          recordedAt: input.recordedAt,
          idempotencyKey: entry.idempotencyKey,
        },
        select: { id: true },
      });

      if (prior) {
        await tx.countEntry.update({
          where: { id: prior.id },
          data: { supersededById: created.id },
        });
      }

      // Roll the latest quantity up onto the read-optimized stage column and
      // bump the Version Token for optimistic-concurrency sync (Req 16.7).
      await tx.lotItem.update({
        where: { id: entry.lotItemId },
        data: { [column]: entry.quantity, version: { increment: 1 } },
      });
    }
  }
}
