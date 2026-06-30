/**
 * Three-way reconciliation math (Requirement 10.3, 10.4; design "Stage-Interval
 * Attribution"). Pure, side-effect-free functions shared by the Packer UI, the
 * server reconciliation service, and the property tests so the net-shortfall and
 * stage-interval attribution definitions cannot drift between them.
 *
 * Definitions (Req 10.3, 10.4):
 *  - per-item NET SHORTFALL          = max(stage1 - stage3, 0)
 *  - lot NET SHORTFALL               = sum of per-item net shortfalls
 *  - Pickup-to-Tagging attribution   = max(stage1 - stage2, 0)
 *  - Tagging-to-Packing attribution  = max(stage2 - stage3, 0)
 *
 * The Investigation auto-creation rule (Req 10.6) fires when the lot net
 * shortfall STRICTLY EXCEEDS the configured Shortfall_Threshold
 * ({@link exceedsShortfallThreshold}).
 */

/** Clamp a difference at zero (losses are never negative). */
function nonNegative(value: number): number {
  return value > 0 ? value : 0;
}

/** Per-item net shortfall = max(stage1 - stage3, 0) (Req 10.3). */
export function perItemNetShortfall(stage1: number, stage3: number): number {
  return nonNegative(stage1 - stage3);
}

/** Pickup-to-Tagging interval attribution = max(stage1 - stage2, 0) (Req 10.4). */
export function pickupToTaggingAttribution(
  stage1: number,
  stage2: number,
): number {
  return nonNegative(stage1 - stage2);
}

/** Tagging-to-Packing interval attribution = max(stage2 - stage3, 0) (Req 10.4). */
export function taggingToPackingAttribution(
  stage2: number,
  stage3: number,
): number {
  return nonNegative(stage2 - stage3);
}

/** One item's Stage 1/2/3 counts to reconcile (per item, optionally per bag). */
export interface ReconcileItemInput {
  itemTypeId: string;
  bagId?: string | null;
  stage1: number;
  /** May be null when Stage 2 was never recorded; treated as Stage 1 then. */
  stage2?: number | null;
  /** May be null when Stage 3 was never recorded; treated as 0 then. */
  stage3?: number | null;
}

/** A reconciled item: side-by-side counts + net shortfall + interval attribution. */
export interface ReconciledItem {
  itemTypeId: string;
  bagId: string | null;
  stage1: number;
  stage2: number;
  stage3: number;
  netShortfall: number;
  pickupToTagging: number;
  taggingToPacking: number;
}

/** Per-bag net-shortfall roll-up (Hostel/PG with active bags — Req 10.5). */
export interface BagShortfall {
  bagId: string;
  netShortfall: number;
}

/** The full lot reconciliation result (Req 10.3, 10.4, 10.5). */
export interface LotReconciliation {
  items: ReconciledItem[];
  lotNetShortfall: number;
  pickupToTaggingTotal: number;
  taggingToPackingTotal: number;
  perBag: BagShortfall[];
}

/**
 * Reconcile a single item. A missing Stage 2 falls back to the Stage 1 value
 * (no tagging loss recorded yet); a missing Stage 3 falls back to 0 (nothing
 * packed yet), so the math is well-defined before every stage is recorded.
 */
export function reconcileItem(input: ReconcileItemInput): ReconciledItem {
  const stage1 = input.stage1;
  const stage2 = input.stage2 ?? input.stage1;
  const stage3 = input.stage3 ?? 0;
  return {
    itemTypeId: input.itemTypeId,
    bagId: input.bagId ?? null,
    stage1,
    stage2,
    stage3,
    netShortfall: perItemNetShortfall(stage1, stage3),
    pickupToTagging: pickupToTaggingAttribution(stage1, stage2),
    taggingToPacking: taggingToPackingAttribution(stage2, stage3),
  };
}

/**
 * Reconcile every item of a lot, producing per-item rows plus the lot net
 * shortfall (sum of per-item net shortfalls), the two stage-interval totals, and
 * a per-bag net-shortfall roll-up for bag-grouped items (Req 10.3, 10.4, 10.5).
 */
export function reconcileLot(
  items: readonly ReconcileItemInput[],
): LotReconciliation {
  const reconciled = items.map(reconcileItem);

  let lotNetShortfall = 0;
  let pickupToTaggingTotal = 0;
  let taggingToPackingTotal = 0;
  const byBag = new Map<string, number>();

  for (const item of reconciled) {
    lotNetShortfall += item.netShortfall;
    pickupToTaggingTotal += item.pickupToTagging;
    taggingToPackingTotal += item.taggingToPacking;
    if (item.bagId) {
      byBag.set(item.bagId, (byBag.get(item.bagId) ?? 0) + item.netShortfall);
    }
  }

  const perBag: BagShortfall[] = [...byBag.entries()].map(
    ([bagId, netShortfall]) => ({ bagId, netShortfall }),
  );

  return {
    items: reconciled,
    lotNetShortfall,
    pickupToTaggingTotal,
    taggingToPackingTotal,
    perBag,
  };
}

/**
 * Does a lot net shortfall trigger automatic Investigation creation (Req 10.6)?
 * True iff the net shortfall STRICTLY EXCEEDS the configured Shortfall_Threshold
 * — a shortfall exactly equal to the threshold does NOT trigger one.
 */
export function exceedsShortfallThreshold(
  lotNetShortfall: number,
  threshold: number,
): boolean {
  return lotNetShortfall > threshold;
}
