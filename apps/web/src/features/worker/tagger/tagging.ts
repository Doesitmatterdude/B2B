import {
  countCellKey,
  unclassifiedDifferenceKeys,
  type DiscrepancyKind,
  type TaggingExpectedItem,
} from '@bls/shared';

/**
 * Pure helpers backing the Tagger {@link TaggingCountFlow} (Req 9.2, 9.3). Kept
 * separate from the React component so the difference detection, classification
 * mapping, and submission-line assembly are unit-testable without rendering.
 */

/** A configured item label keyed by its catalog item type id. */
export interface ItemLabel {
  itemTypeId: string;
  label: string;
}

/** The Stage 2 recount form value shape. */
export interface TaggingFormValues {
  /** Recounted quantity per (itemType, bag) cell, keyed by `countCellKey`. */
  counts: Record<string, number>;
  /** Chosen discrepancy classification per cell (only where there is a diff). */
  classifications: Record<string, DiscrepancyKind | ''>;
}

/** A cell of the expected-vs-actual view (carries identity + expected count). */
export interface TaggingCell {
  key: string;
  itemTypeId: string;
  bagId: string | null;
  expected: number;
}

/** Build the ordered list of recount cells from a lot's expected items. */
export function taggingCells(items: TaggingExpectedItem[]): TaggingCell[] {
  return items.map((item) => ({
    key: countCellKey(item.itemTypeId, item.bagId),
    itemTypeId: item.itemTypeId,
    bagId: item.bagId,
    expected: item.expected,
  }));
}

/** The default `counts` map: each cell initialised to its Stage 1 expected value. */
export function defaultTaggingCounts(
  cells: TaggingCell[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const cell of cells) counts[cell.key] = cell.expected;
  return counts;
}

/** Cell keys whose recounted quantity differs from the Stage 1 expected value. */
export function differingCellKeys(
  cells: TaggingCell[],
  counts: Record<string, number>,
): string[] {
  return cells
    .filter((cell) => (counts[cell.key] ?? 0) !== cell.expected)
    .map((cell) => cell.key);
}

/**
 * Classified discrepancy entries assembled from the form: one per differing cell
 * that the Tagger has classified, with `quantity` = |expected − actual| and the
 * chosen {@link DiscrepancyKind} (Req 9.3).
 */
export function buildDiscrepancies(
  cells: TaggingCell[],
  values: TaggingFormValues,
): {
  itemTypeId: string;
  bagId: string | null;
  kind: DiscrepancyKind;
  quantity: number;
}[] {
  const out: {
    itemTypeId: string;
    bagId: string | null;
    kind: DiscrepancyKind;
    quantity: number;
  }[] = [];
  for (const cell of cells) {
    const actual = values.counts[cell.key] ?? 0;
    const kind = values.classifications[cell.key];
    if (actual !== cell.expected && kind) {
      out.push({
        itemTypeId: cell.itemTypeId,
        bagId: cell.bagId,
        kind,
        quantity: Math.abs(cell.expected - actual),
      });
    }
  }
  return out;
}

/** Assemble the Stage 2 recount lines (one per cell) for submission. */
export function buildStage2Lines(
  cells: TaggingCell[],
  counts: Record<string, number>,
): { itemTypeId: string; bagId: string | null; quantity: number }[] {
  return cells.map((cell) => ({
    itemTypeId: cell.itemTypeId,
    bagId: cell.bagId,
    quantity: counts[cell.key] ?? 0,
  }));
}

/**
 * Cell keys with an UNCLASSIFIED difference (Req 9.3): a recounted quantity that
 * differs from the Stage 1 expected value but has no chosen classification.
 * Reuses the shared {@link unclassifiedDifferenceKeys} so the UI pre-flags
 * exactly what the server would reject.
 */
export function unclassifiedKeys(
  cells: TaggingCell[],
  values: TaggingFormValues,
): string[] {
  const expectedByCell: Record<string, number> = {};
  for (const cell of cells) expectedByCell[cell.key] = cell.expected;
  const lines = buildStage2Lines(cells, values.counts);
  const classifications = cells
    .filter((cell) => values.classifications[cell.key])
    .map((cell) => ({ itemTypeId: cell.itemTypeId, bagId: cell.bagId }));
  return unclassifiedDifferenceKeys(lines, expectedByCell, classifications);
}
