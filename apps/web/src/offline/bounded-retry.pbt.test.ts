import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { SyncEntry } from '@bls/shared';
import type { CountQueueEntry } from './db';
import {
  MAX_SYNC_RETRIES,
  reduceAfterAttempt,
  type SyncSignal,
} from './queue-repo';

// Feature: bucato-laundry-service, Property 28: Bounded sync retry —
// For any offline entry whose synchronization fails transiently, the entry is
// retried at most five times using the same idempotency key, after which it is
// marked as a sync failure requiring manual retry; an entry that conflicts with
// changed server state is rejected and the existing server state is retained.
// Validates: Requirements 16.5, 16.6

/**
 * Property 28 exercises the WEB count-queue retry reducer (`queue-repo`'s pure
 * `reduceAfterAttempt`), which `pwa/sync-queue.ts` drives after each `POST /sync`
 * attempt. The bounded-retry rule is pure, so it is tested here directly without
 * IndexedDB.
 */

/** A placeholder wire payload — irrelevant to the retry rule, kept type-correct. */
const samplePayload: SyncEntry = {
  op: 'UPDATE_LOT',
  idempotencyKey: 'idem-placeholder',
  recordedAt: '2020-01-01T00:00:00.000Z',
  lotId: '00000000-0000-0000-0000-000000000000',
  baseVersion: 0,
};

/** A fresh PENDING entry with a stable idempotency key. */
function freshEntry(): CountQueueEntry {
  return {
    id: 'k',
    idempotencyKey: 'k',
    recordedAt: '2020-01-01T00:00:00.000Z',
    enqueuedAt: '2020-01-01T00:00:00.000Z',
    state: 'PENDING',
    retries: 0,
    baseVersion: null,
    payload: samplePayload,
    mediaRefs: [],
  };
}

const signalArb = fc.constantFrom<SyncSignal>(
  'applied',
  'replayed',
  'version-conflict',
  'conflict',
  'transient',
);

describe('Property 28: bounded sync retry', () => {
  it('a run of transient failures retries at most 5 times (same key) then marks FAILED', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 }), (attempts) => {
        let entry = freshEntry();
        for (let i = 0; i < attempts; i += 1) {
          entry = reduceAfterAttempt(entry, 'transient');
          // The retry counter never exceeds the bound (Req 16.6).
          expect(entry.retries).toBeLessThanOrEqual(MAX_SYNC_RETRIES);
          // The idempotency key is preserved across retries (same-key replay).
          expect(entry.idempotencyKey).toBe('k');
        }

        if (attempts >= MAX_SYNC_RETRIES) {
          // After exhausting the bound, the entry requires manual retry.
          expect(entry.state).toBe('FAILED');
          expect(entry.retries).toBe(MAX_SYNC_RETRIES);
        } else {
          // Still within budget: stays queued for another automatic attempt.
          expect(entry.state).toBe('PENDING');
          expect(entry.retries).toBe(attempts);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('a conflict (server state changed / version stale) is rejected without consuming a retry; server state retained', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<SyncSignal>('conflict', 'version-conflict'),
        fc.integer({ min: 0, max: MAX_SYNC_RETRIES - 1 }),
        (conflictSignal, priorRetries) => {
          const entry: CountQueueEntry = { ...freshEntry(), retries: priorRetries };
          const next = reduceAfterAttempt(entry, conflictSignal);

          // Marked CONFLICT (not retried) and the retry counter is not bumped —
          // the server state is retained and surfaced for manual handling.
          expect(next.state).toBe('CONFLICT');
          expect(next.retries).toBe(priorRetries);
          expect(next.lastError).toBe(
            conflictSignal === 'version-conflict'
              ? 'SYNC_VERSION_CONFLICT'
              : 'SYNC_CONFLICT',
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  it('terminal entries never resurrect: any later signal leaves an APPLIED/CONFLICT/FAILED entry untouched', () => {
    fc.assert(
      fc.property(
        fc.array(signalArb, { minLength: 1, maxLength: 30 }),
        fc.array(signalArb, { minLength: 0, maxLength: 30 }),
        (driveToTerminal, laterSignals) => {
          let entry = freshEntry();
          for (const s of driveToTerminal) entry = reduceAfterAttempt(entry, s);

          if (entry.state === 'PENDING') return; // not yet terminal; nothing to assert

          const frozen = entry;
          for (const s of laterSignals) {
            const after = reduceAfterAttempt(frozen, s);
            // A terminal entry is immutable under any further signal: no
            // double-apply, no extra retry, no state change.
            expect(after).toEqual(frozen);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('a successful apply/replay terminates the entry as APPLIED', () => {
    fc.assert(
      fc.property(fc.constantFrom<SyncSignal>('applied', 'replayed'), (s) => {
        const next = reduceAfterAttempt(freshEntry(), s);
        expect(next.state).toBe('APPLIED');
        expect(next.lastError).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });
});
