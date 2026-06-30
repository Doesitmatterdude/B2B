import { countLinesGrandTotal, isValidStage1Quantity } from '@bls/shared';

/**
 * Pure helpers backing the pickup {@link CountGrid} (Req 8.1, 8.2, 8.7). Kept
 * separate from the React component so the count-key encoding, grand-total
 * recompute, and line assembly are unit-testable without rendering.
 */

/** A configured per-client Item_Column (Req 4.3). */
export interface CountColumn {
  itemTypeId: string;
  label: string;
}

/** An Active bag for a Hostel/PG client (Req 7, 8.7). */
export interface BagOption {
  id: string;
  label: string;
}

/** A Stage 1 line ready to submit (mirrors the shared stage1 line shape). */
export interface PickupLine {
  itemTypeId: string;
  bagId: string | null;
  quantity: number;
}

/**
 * Stable form-field key for a (item column, bag) cell. Standard (no-bag) lines
 * use the bare `itemTypeId`; bag-grouped lines append the bag id so each bag has
 * its own input per column (Req 8.7).
 */
export function countKey(itemTypeId: string, bagId: string | null): string {
  return bagId ? `${itemTypeId}__${bagId}` : itemTypeId;
}

/** Coerce a raw form value (number | '' | NaN) to a non-negative count. */
export function toQuantity(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Live grand total across every count cell (Req 8.2, 8.7): the arithmetic sum of
 * all per-item counts, including every bag's counts. Reuses the shared
 * {@link countLinesGrandTotal} so the web total and the server roll-up share one
 * definition (design Property 6).
 */
export function gridGrandTotal(counts: Record<string, unknown>): number {
  const lines = Object.values(counts).map((v) => ({ quantity: toQuantity(v) }));
  return countLinesGrandTotal(lines);
}

/**
 * Assemble the Stage 1 submission lines from the grid: one line per configured
 * column, and — when the client has Active bags — one line per (column, bag).
 */
export function buildPickupLines(
  columns: CountColumn[],
  bags: BagOption[],
  counts: Record<string, unknown>,
): PickupLine[] {
  const lines: PickupLine[] = [];
  for (const column of columns) {
    if (bags.length > 0) {
      for (const bag of bags) {
        lines.push({
          itemTypeId: column.itemTypeId,
          bagId: bag.id,
          quantity: toQuantity(counts[countKey(column.itemTypeId, bag.id)]),
        });
      }
    } else {
      lines.push({
        itemTypeId: column.itemTypeId,
        bagId: null,
        quantity: toQuantity(counts[countKey(column.itemTypeId, null)]),
      });
    }
  }
  return lines;
}

/**
 * The form-field keys whose entered quantity is out of the accepted Stage 1
 * range (integer 0..9,999 — Req 8.8). Used to surface per-field errors while
 * retaining the other entered values.
 */
export function invalidCountKeys(counts: Record<string, unknown>): string[] {
  return Object.entries(counts)
    .filter(([, v]) => !isValidStage1Quantity(toQuantity(v)))
    .map(([key]) => key);
}
