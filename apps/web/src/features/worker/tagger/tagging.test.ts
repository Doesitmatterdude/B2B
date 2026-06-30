import { describe, expect, it } from 'vitest';
import type { TaggingExpectedItem } from '@bls/shared';
import {
  buildDiscrepancies,
  buildStage2Lines,
  defaultTaggingCounts,
  differingCellKeys,
  taggingCells,
  unclassifiedKeys,
  type TaggingFormValues,
} from './tagging';

/**
 * Unit tests for the Tagger pure helpers (task 18.1). These back the
 * {@link TaggingCountFlow} difference detection + classification rules (Req 9.2,
 * 9.3) and mirror the server's `@bls/shared` enforcement so web and API agree.
 */

const items: TaggingExpectedItem[] = [
  { itemTypeId: 'it-1', bagId: null, expected: 10, stage2Count: null },
  { itemTypeId: 'it-2', bagId: 'bag-a', expected: 4, stage2Count: null },
];
const cells = taggingCells(items);

function values(
  counts: Record<string, number>,
  classifications: TaggingFormValues['classifications'] = {},
): TaggingFormValues {
  return { counts, classifications };
}

describe('tagging helpers', () => {
  it('derives stable cells with a bag-aware key and Stage 1 expected value', () => {
    expect(cells).toEqual([
      { key: 'it-1', itemTypeId: 'it-1', bagId: null, expected: 10 },
      { key: 'it-2__bag-a', itemTypeId: 'it-2', bagId: 'bag-a', expected: 4 },
    ]);
  });

  it('defaults each recount cell to its Stage 1 expected value', () => {
    expect(defaultTaggingCounts(cells)).toEqual({ 'it-1': 10, 'it-2__bag-a': 4 });
  });

  it('flags only cells whose recount differs from the expected value', () => {
    expect(differingCellKeys(cells, { 'it-1': 10, 'it-2__bag-a': 4 })).toEqual([]);
    expect(differingCellKeys(cells, { 'it-1': 7, 'it-2__bag-a': 4 })).toEqual([
      'it-1',
    ]);
  });

  it('reports an unclassified difference until a classification is chosen (Req 9.3)', () => {
    const unclassified = unclassifiedKeys(cells, values({ 'it-1': 7, 'it-2__bag-a': 4 }));
    expect(unclassified).toEqual(['it-1']);

    const classified = unclassifiedKeys(
      cells,
      values({ 'it-1': 7, 'it-2__bag-a': 4 }, { 'it-1': 'MISSING' }),
    );
    expect(classified).toEqual([]);
  });

  it('builds discrepancies only for classified differences with abs quantity (Req 9.3)', () => {
    const discrepancies = buildDiscrepancies(
      cells,
      values({ 'it-1': 7, 'it-2__bag-a': 4 }, { 'it-1': 'MISSING' }),
    );
    expect(discrepancies).toEqual([
      { itemTypeId: 'it-1', bagId: null, kind: 'MISSING', quantity: 3 },
    ]);
  });

  it('assembles one recount line per cell preserving bag association', () => {
    const lines = buildStage2Lines(cells, { 'it-1': 9, 'it-2__bag-a': 4 });
    expect(lines).toEqual([
      { itemTypeId: 'it-1', bagId: null, quantity: 9 },
      { itemTypeId: 'it-2', bagId: 'bag-a', quantity: 4 },
    ]);
  });
});
