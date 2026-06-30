import type { SyncEntry } from '@bls/shared';
import {
  COUNT_QUEUE,
  getDb,
  type CountQueueEntry,
  type SyncEntryState,
} from './db';

/**
 * Count-queue repository (Requirement 16). Owns enqueue/dequeue of offline count
 * submissions, the bounded retry counter, and the ascending-timestamp drain
 * ordering.
 *
 * The pure reducers/comparators below carry the actual rules (drain ordering —
 * Req 16.2; bounded retry — Req 16.6) and are unit/property tested without
 * IndexedDB; the async methods are a thin persistence wrapper around them.
 */

/** Maximum synchronization retries with the same idempotency key (Req 16.6). */
export const MAX_SYNC_RETRIES = 5;

/**
 * The result signal of a single synchronization attempt:
 *  - `applied`          — server created/applied the entry (201).
 *  - `replayed`         — idempotent no-op for an already-applied key (200).
 *  - `version-conflict` — `409 SYNC_VERSION_CONFLICT` (base version stale).
 *  - `conflict`         — `409 SYNC_CONFLICT` (server state otherwise changed).
 *  - `transient`        — a 5xx / network error eligible for retry.
 */
export type SyncSignal =
  | 'applied'
  | 'replayed'
  | 'version-conflict'
  | 'conflict'
  | 'transient';

/** Input needed to enqueue a new offline count submission. */
export interface EnqueueInput {
  idempotencyKey: string;
  recordedAt: string;
  payload: SyncEntry;
  /** Captured base version token of the target record (null for creates — Req 16.7). */
  baseVersion?: number | null;
  mediaRefs?: string[];
}

// ── Pure rules (drain ordering + bounded retry) ──────────────────────────────

/**
 * Ascending comparator by recorded UTC timestamp (Req 16.2), forming a
 * CONSISTENT TOTAL ORDER: ties on `recordedAt` are broken by the stable enqueue
 * time, and any remaining tie is broken by the unique entry `id`. Because the
 * `id` is unique per queued entry, two DISTINCT entries never compare equal, so
 * the comparator is antisymmetric (sign(cmp(a,b)) === -sign(cmp(b,a))) and
 * transitive for all inputs — including equal timestamps. Pure, so the ordering
 * can be property tested independently of IndexedDB.
 */
export function compareByRecordedAt(
  a: Pick<CountQueueEntry, 'id' | 'recordedAt' | 'enqueuedAt'>,
  b: Pick<CountQueueEntry, 'id' | 'recordedAt' | 'enqueuedAt'>,
): number {
  if (a.recordedAt < b.recordedAt) return -1;
  if (a.recordedAt > b.recordedAt) return 1;
  if (a.enqueuedAt < b.enqueuedAt) return -1;
  if (a.enqueuedAt > b.enqueuedAt) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * Compute the drain order: only PENDING entries are eligible, sorted ascending
 * by recorded UTC timestamp (Req 16.2). Pure and non-mutating.
 */
export function orderForDrain<T extends CountQueueEntry>(entries: readonly T[]): T[] {
  return entries
    .filter((e) => e.state === 'PENDING')
    .slice()
    .sort(compareByRecordedAt);
}

/**
 * Apply a synchronization-attempt result to an entry, returning the next entry
 * state (Req 16.6). Pure: only PENDING entries change; terminal entries
 * (APPLIED/CONFLICT/FAILED) are returned untouched so a stray duplicate signal
 * can never resurrect or over-count them.
 *
 * Transient failures increment the retry counter; once it reaches
 * {@link MAX_SYNC_RETRIES} the entry is marked FAILED (manual retry required).
 * Conflicts move straight to CONFLICT (server state is retained — Req 16.5,
 * 16.8) without consuming a retry.
 */
export function reduceAfterAttempt(
  entry: CountQueueEntry,
  signal: SyncSignal,
): CountQueueEntry {
  if (entry.state !== 'PENDING') return entry;

  switch (signal) {
    case 'applied':
    case 'replayed':
      return { ...entry, state: 'APPLIED', lastError: undefined };
    case 'version-conflict':
      return { ...entry, state: 'CONFLICT', lastError: 'SYNC_VERSION_CONFLICT' };
    case 'conflict':
      return { ...entry, state: 'CONFLICT', lastError: 'SYNC_CONFLICT' };
    case 'transient': {
      const retries = entry.retries + 1;
      const state: SyncEntryState =
        retries >= MAX_SYNC_RETRIES ? 'FAILED' : 'PENDING';
      return { ...entry, retries, state };
    }
    default:
      return entry;
  }
}

// ── IndexedDB-backed persistence ─────────────────────────────────────────────

/** Enqueue a new offline count submission in the PENDING state (Req 16.1). */
export async function enqueueCount(input: EnqueueInput): Promise<CountQueueEntry> {
  const entry: CountQueueEntry = {
    id: input.idempotencyKey,
    idempotencyKey: input.idempotencyKey,
    recordedAt: input.recordedAt,
    enqueuedAt: new Date().toISOString(),
    state: 'PENDING',
    retries: 0,
    baseVersion: input.baseVersion ?? null,
    payload: input.payload,
    mediaRefs: input.mediaRefs ?? [],
  };
  const db = await getDb();
  // `put` keyed on the idempotency key makes re-enqueue idempotent (Req 16.3).
  await db.put(COUNT_QUEUE, entry);
  return entry;
}

/** All queued count entries. */
export async function allCountEntries(): Promise<CountQueueEntry[]> {
  const db = await getDb();
  return db.getAll(COUNT_QUEUE);
}

/** PENDING entries in ascending recorded-UTC-timestamp order (drain order — Req 16.2). */
export async function pendingInDrainOrder(): Promise<CountQueueEntry[]> {
  return orderForDrain(await allCountEntries());
}

/** Persist the post-attempt state of an entry (Req 16.6). */
export async function recordAttempt(
  entry: CountQueueEntry,
  signal: SyncSignal,
): Promise<CountQueueEntry> {
  const next = reduceAfterAttempt(entry, signal);
  const db = await getDb();
  await db.put(COUNT_QUEUE, next);
  return next;
}

/** Count entries currently in a given state (powers the sync indicator badge). */
export async function countByState(state: SyncEntryState): Promise<number> {
  const db = await getDb();
  return db.countFromIndex(COUNT_QUEUE, 'by-state', state);
}

/** Remove an entry from the queue (e.g. after it is confirmed APPLIED). */
export async function removeEntry(id: string): Promise<void> {
  const db = await getDb();
  await db.delete(COUNT_QUEUE, id);
}

/** Reset a FAILED/CONFLICT entry back to PENDING for a manual retry (Req 16.6). */
export async function resetForManualRetry(id: string): Promise<void> {
  const db = await getDb();
  const entry = await db.get(COUNT_QUEUE, id);
  if (!entry) return;
  await db.put(COUNT_QUEUE, { ...entry, state: 'PENDING', retries: 0 });
}
