import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { SyncEntry } from '@bls/shared';
import type { CountQueueEntry } from './db';
import { compareByRecordedAt, orderForDrain } from './queue-repo';

// Feature: bucato-laundry-service, Property 26: Sync queue ordering —
// For any set of locally stored offline entries, synchronization processes
// them in ascending order of their recorded UTC timestamps.
// Validates: Requirements 16.2

/**
 * Property 26 exercises the WEB count-queue drain ordering (`queue-repo`'s pure
 * `orderForDrain` / `compareByRecordedAt`), which `pwa/sync-queue.ts` iterates
 * to drain the offline queue. The ordering rule is pure, so it is tested here
 * directly without IndexedDB.
 */

/** A placeholder wire payload — irrelevant to ordering, kept type-correct. */
const samplePayload: SyncEntry = {
  op: 'UPDATE_LOT',
  idempotencyKey: 'idem-placeholder',
  recordedAt: '2020-01-01T00:00:00.000Z',
  lotId: '00000000-0000-0000-0000-000000000000',
  baseVersion: 0,
};

/** Build a fully-typed queue entry from generated ordering-relevant fields. */
function makeEntry(
  i: number,
  recordedAt: string,
  enqueuedAt: string,
  state: CountQueueEntry['state'],
): CountQueueEntry {
  const key = `entry-${i}`;
  return {
    id: key,
    idempotencyKey: key,
    recordedAt,
    enqueuedAt,
    state,
    retries: 0,
    baseVersion: null,
    payload: samplePayload,
    mediaRefs: [],
  };
}

/** An ISO-8601 UTC timestamp arbitrary. */
const isoArb = fc
  .date({
    min: new Date('2020-01-01T00:00:00Z'),
    max: new Date('2035-01-01T00:00:00Z'),
  })
  .map((d) => d.toISOString());

/** A generated entry shape: recorded + enqueued timestamps and a lifecycle state. */
const entryShapeArb = fc.record({
  recordedAt: isoArb,
  enqueuedAt: isoArb,
  state: fc.constantFrom<CountQueueEntry['state']>(
    'PENDING',
    'APPLIED',
    'CONFLICT',
    'FAILED',
  ),
});

describe('Property 26: sync queue ordering', () => {
  it('drains PENDING entries in ascending recorded-UTC-timestamp order', () => {
    fc.assert(
      fc.property(
        fc.array(entryShapeArb, { minLength: 0, maxLength: 30 }),
        (shapes) => {
          const entries = shapes.map((s, i) =>
            makeEntry(i, s.recordedAt, s.enqueuedAt, s.state),
          );

          const ordered = orderForDrain(entries);

          // Only PENDING entries are eligible for the drain (Req 16.2).
          expect(ordered.every((e) => e.state === 'PENDING')).toBe(true);
          expect(ordered.length).toBe(
            entries.filter((e) => e.state === 'PENDING').length,
          );

          // The processed sequence is non-decreasing by recorded UTC timestamp,
          // with the stable enqueue time as the deterministic tiebreak.
          for (let i = 1; i < ordered.length; i += 1) {
            const prev = ordered[i - 1];
            const curr = ordered[i];
            expect(prev.recordedAt <= curr.recordedAt).toBe(true);
            if (prev.recordedAt === curr.recordedAt) {
              expect(prev.enqueuedAt <= curr.enqueuedAt).toBe(true);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('order is independent of the input insertion order (a simulated drain visits ascending timestamps)', () => {
    fc.assert(
      fc.property(
        fc.array(entryShapeArb, { minLength: 1, maxLength: 30 }),
        fc.array(fc.integer(), { minLength: 0, maxLength: 30 }),
        (shapes, shuffleSeed) => {
          const entries = shapes.map((s, i) =>
            makeEntry(i, s.recordedAt, s.enqueuedAt, 'PENDING'),
          );

          // Deterministically permute the input using the generated seed so the
          // ordering result must not depend on insertion order.
          const permuted = entries
            .map((e, i) => ({ e, k: shuffleSeed[i % Math.max(shuffleSeed.length, 1)] ?? i }))
            .sort((a, b) => a.k - b.k)
            .map((x) => x.e);

          const fromOriginal = orderForDrain(entries).map((e) => e.id);
          const fromPermuted = orderForDrain(permuted).map((e) => e.id);

          // Stable comparator => identical drain order regardless of input order.
          expect(fromPermuted).toEqual(fromOriginal);

          // A simulated drain loop visits entries in non-decreasing recorded time.
          const visited: string[] = [];
          for (const entry of orderForDrain(permuted)) {
            visited.push(entry.recordedAt);
          }
          const sorted = [...visited].sort();
          expect(visited).toEqual(sorted);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('comparator is a consistent total order on recorded timestamps', () => {
    fc.assert(
      fc.property(isoArb, isoArb, (a, b) => {
        const ea = makeEntry(0, a, a, 'PENDING');
        const eb = makeEntry(1, b, b, 'PENDING');
        const ab = compareByRecordedAt(ea, eb);
        const ba = compareByRecordedAt(eb, ea);
        // Antisymmetry: sign(cmp(a,b)) === -sign(cmp(b,a)).
        expect(Math.sign(ab)).toBe(-Math.sign(ba));
      }),
      { numRuns: 100 },
    );
  });
});
