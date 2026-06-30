import { describe, expect, it } from 'vitest';
import {
  buildPickupLines,
  countKey,
  gridGrandTotal,
  invalidCountKeys,
  toQuantity,
} from './grid';

const columns = [
  { itemTypeId: 'it-1', label: 'Bedsheet' },
  { itemTypeId: 'it-2', label: 'Towel' },
];
const bags = [
  { id: 'bag-a', label: 'Bag A' },
  { id: 'bag-b', label: 'Bag B' },
];

describe('count-grid helpers', () => {
  it('encodes a stable count key with and without a bag', () => {
    expect(countKey('it-1', null)).toBe('it-1');
    expect(countKey('it-1', 'bag-a')).toBe('it-1__bag-a');
  });

  it('coerces raw values (number | empty | NaN) to a non-negative count', () => {
    expect(toQuantity(5)).toBe(5);
    expect(toQuantity('')).toBe(0);
    expect(toQuantity(Number.NaN)).toBe(0);
    expect(toQuantity('12')).toBe(12);
  });

  it('grand total equals the arithmetic sum across all cells (Req 8.2, 8.7)', () => {
    expect(gridGrandTotal({ a: 3, b: 4, c: '' })).toBe(7);
    expect(gridGrandTotal({})).toBe(0);
  });

  it('builds one line per column for a standard (no-bag) client', () => {
    const lines = buildPickupLines(columns, [], { 'it-1': 10, 'it-2': 2 });
    expect(lines).toEqual([
      { itemTypeId: 'it-1', bagId: null, quantity: 10 },
      { itemTypeId: 'it-2', bagId: null, quantity: 2 },
    ]);
  });

  it('builds one line per (column, bag) when the client has active bags (Req 8.7)', () => {
    const counts = {
      'it-1__bag-a': 1,
      'it-1__bag-b': 2,
      'it-2__bag-a': 3,
      'it-2__bag-b': 4,
    };
    const lines = buildPickupLines(columns, bags, counts);
    expect(lines).toHaveLength(4);
    expect(lines).toContainEqual({ itemTypeId: 'it-1', bagId: 'bag-b', quantity: 2 });
    expect(lines.reduce((s, l) => s + l.quantity, 0)).toBe(10);
  });

  it('flags only out-of-range cells (integer 0..9,999 — Req 8.8)', () => {
    const invalid = invalidCountKeys({ ok: 5, neg: -1, big: 10_000, frac: 2.5 });
    expect(invalid.sort()).toEqual(['big', 'frac', 'neg']);
  });
});
