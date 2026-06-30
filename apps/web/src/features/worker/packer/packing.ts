import {
  perItemNetShortfall,
  pickupToTaggingAttribution,
  taggingToPackingAttribution,
  type PackerQueueItem,
  type ReconciliationItem,
} from '@bls/shared';

/**
 * Pure helpers backing the Packer {@link PackingCountFlow} and {@link PackerQueue}
 * (Req 10.1-10.4). Kept separate from the React components so the Hotel-first
 * queue ordering, the three-way reconciliation display rows, and the Stage 3
 * submission-line assembly are unit-testable without rendering.
 */

/** A configured item label keyed by its catalog item type id. */
export interface ItemLabel {
  itemTypeId: string;
  label: string;
}

/**
 * Order the Packer queue (Req 10.1): Hotel-client lots first, then all other
 * clients, each group by earliest Stage 1 timestamp (nulls last). Pure and
 * stable so the UI ordering matches the server's exactly. Returns a new array.
 */
export function orderPackerQueue(
  items: readonly PackerQueueItem[],
): PackerQueueItem[] {
  const rank = (item: PackerQueueItem) => (item.clientType === 'HOTEL' ? 0 : 1);
  const at = (item: PackerQueueItem) =>
    item.stage1At ? Date.parse(item.stage1At) : Number.MAX_SAFE_INTEGER;
  return [...items].sort((a, b) => rank(a) - rank(b) || at(a) - at(b));
}

/** A single editable Stage 3 packing-count cell (per item, optionally per bag). */
export interface PackingCell {
  key: string;
  itemTypeId: string;
  bagId: string | null;
  stage1: number;
  stage2: number;
  /** The reference Stage 3 default shown to the Packer (the Stage 2 count). */
  reference: number;
}

/** Stable key for a per-item (and per-bag) count cell, matching the server. */
export function packingCellKey(
  itemTypeId: string,
  bagId: string | null | undefined,
): string {
  return bagId ? `${itemTypeId}__${bagId}` : itemTypeId;
}

/**
 * Build the ordered list of packing cells from the reconciliation view items.
 * The recount defaults to the Stage 2 count (the latest known good count).
 */
export function packingCells(items: ReconciliationItem[]): PackingCell[] {
  return items.map((item) => ({
    key: packingCellKey(item.itemTypeId, item.bagId),
    itemTypeId: item.itemTypeId,
    bagId: item.bagId,
    stage1: item.stage1,
    stage2: item.stage2,
    reference: item.stage2,
  }));
}

/** The default `counts` map: each cell initialised to its Stage 2 reference. */
export function defaultPackingCounts(
  cells: PackingCell[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const cell of cells) counts[cell.key] = cell.reference;
  return counts;
}

/** Assemble the Stage 3 packing lines (one per cell) for submission. */
export function buildStage3Lines(
  cells: PackingCell[],
  counts: Record<string, number>,
): { itemTypeId: string; bagId: string | null; quantity: number }[] {
  return cells.map((cell) => ({
    itemTypeId: cell.itemTypeId,
    bagId: cell.bagId,
    quantity: counts[cell.key] ?? 0,
  }));
}

/** A live three-way reconciliation row recomputed from the Packer's entry. */
export interface LiveReconciliationRow {
  key: string;
  itemTypeId: string;
  bagId: string | null;
  stage1: number;
  stage2: number;
  stage3: number;
  netShortfall: number;
  pickupToTagging: number;
  taggingToPacking: number;
}

/**
 * Recompute the live reconciliation rows from the Packer's current entry, reusing
 * the shared net-shortfall + attribution math (Req 10.3, 10.4) so the on-screen
 * preview matches the server's computation exactly.
 */
export function liveReconciliation(
  cells: PackingCell[],
  counts: Record<string, number>,
): { rows: LiveReconciliationRow[]; lotNetShortfall: number } {
  let lotNetShortfall = 0;
  const rows = cells.map((cell) => {
    const stage3 = Number(counts[cell.key] ?? 0);
    const netShortfall = perItemNetShortfall(cell.stage1, stage3);
    lotNetShortfall += netShortfall;
    return {
      key: cell.key,
      itemTypeId: cell.itemTypeId,
      bagId: cell.bagId,
      stage1: cell.stage1,
      stage2: cell.stage2,
      stage3,
      netShortfall,
      pickupToTagging: pickupToTaggingAttribution(cell.stage1, cell.stage2),
      taggingToPacking: taggingToPackingAttribution(cell.stage2, stage3),
    };
  });
  return { rows, lotNetShortfall };
}
