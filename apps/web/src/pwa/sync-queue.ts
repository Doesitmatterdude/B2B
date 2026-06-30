import type { SyncResult } from '@bls/shared';
import { api, ApiError } from '@/lib/api-client';
import { signalForError, signalForOutcome } from '@/offline/conflict';
import {
  countByState,
  pendingInDrainOrder,
  recordAttempt,
  type SyncSignal,
} from '@/offline/queue-repo';
import type { CountQueueEntry } from '@/offline/db';
import { drainMediaQueue } from '@/offline/media-queue';
import { syncStore } from '@/stores/sync.store';

/**
 * Count-data sync drain (Requirement 16.2, 16.3, 16.6). Drains the offline count
 * queue in ascending recorded-UTC-timestamp order, applying each entry via
 * `POST /sync` and recording the outcome (apply / replay / conflict / retry).
 *
 * The media queue is drained INDEPENDENTLY (Req 16.9): media uploads are kicked
 * off alongside count sync but a slow/failed upload never blocks the count
 * drain.
 */

/** Posts a single entry to the server; pluggable so the drain is testable. */
export type SyncTransport = (entry: CountQueueEntry) => Promise<SyncSignal>;

/** Default transport: `POST /sync` with the entry's idempotency key (Req 16.3). */
export const defaultSyncTransport: SyncTransport = async (entry) => {
  try {
    const result = await api.post<SyncResult>('/sync', entry.payload, {
      idempotencyKey: entry.idempotencyKey,
    });
    return signalForOutcome(result.outcome);
  } catch (error) {
    return signalForError(error instanceof ApiError ? error : error);
  }
};

/** Refresh the sync store's queue tallies (drives the badge — Req 16.6). */
export async function refreshTallies(): Promise<void> {
  const [pending, conflicts, failed] = await Promise.all([
    countByState('PENDING'),
    countByState('CONFLICT'),
    countByState('FAILED'),
  ]);
  syncStore.getState().setTallies({ pending, conflicts, failed });
}

/**
 * Drain the count queue once: process every currently-PENDING entry in ascending
 * recorded UTC timestamp order (Req 16.2). Each entry is attempted with its
 * stable idempotency key; transient failures stay queued (bounded retry — Req
 * 16.6) while conflicts are surfaced with server state retained (Req 16.5, 16.8).
 *
 * Returns the number of entries that reached a terminal (APPLIED/CONFLICT/FAILED)
 * state this pass.
 */
export async function drainCountQueue(
  transport: SyncTransport = defaultSyncTransport,
): Promise<number> {
  const store = syncStore.getState();
  store.setSyncing(true);

  // Kick the independent media queue off in parallel; never await it here so a
  // large/failed media upload cannot block count sync (Req 16.9).
  void drainMediaQueue();

  let terminal = 0;
  try {
    const entries = await pendingInDrainOrder();
    for (const entry of entries) {
      const signal = await transport(entry);
      const next = await recordAttempt(entry, signal);
      if (next.state !== 'PENDING') terminal += 1;
    }
    await refreshTallies();
    syncStore.getState().markSynced();
  } finally {
    syncStore.getState().setSyncing(false);
  }
  return terminal;
}
