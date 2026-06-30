import { create } from 'zustand';

/**
 * Synchronization UI state for the worker PWA (Requirement 16.6). Tracks
 * connectivity, in-flight sync activity, and the queue tallies that drive the
 * offline / pending / failed badge (`components/sync-indicator`).
 *
 * The queue itself lives in IndexedDB (`offline/queue-repo.ts`); this store
 * mirrors a lightweight, render-friendly summary that the drain loop refreshes
 * after each pass.
 */
interface SyncState {
  /** Browser connectivity (mirrors `navigator.onLine`). */
  online: boolean;
  /** True while the count queue is actively draining. */
  syncing: boolean;
  /** Count entries awaiting synchronization (PENDING). */
  pending: number;
  /** Count entries that hit a conflict, server state retained (CONFLICT). */
  conflicts: number;
  /** Count entries that exhausted retries and need manual retry (FAILED). */
  failed: number;
  /** Timestamp (ISO) of the last completed drain pass, if any. */
  lastSyncedAt: string | null;

  setOnline: (online: boolean) => void;
  setSyncing: (syncing: boolean) => void;
  setTallies: (t: { pending: number; conflicts: number; failed: number }) => void;
  markSynced: () => void;
}

export const useSyncStore = create<SyncState>((set) => ({
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  syncing: false,
  pending: 0,
  conflicts: 0,
  failed: 0,
  lastSyncedAt: null,

  setOnline: (online) => set({ online }),
  setSyncing: (syncing) => set({ syncing }),
  setTallies: ({ pending, conflicts, failed }) =>
    set({ pending, conflicts, failed }),
  markSynced: () => set({ lastSyncedAt: new Date().toISOString() }),
}));

/** Imperative snapshot accessors for use outside React (e.g. the drain loop). */
export const syncStore = {
  getState: useSyncStore.getState,
  setState: useSyncStore.setState,
};
