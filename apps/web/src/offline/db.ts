import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { SyncEntry } from '@bls/shared';

/**
 * IndexedDB offline storage layer for the worker PWA (Requirement 16).
 *
 * Four object stores back the offline experience (design Offline Sync >
 * Storage):
 *  - `countQueue` — pending Stage 1/4 count submissions, each with a client
 *    idempotency key, the recorded UTC timestamp, the captured base version
 *    token, and a retry counter (Req 16.1, 16.6, 16.7).
 *  - `mediaQueue` — pending resumable media uploads, drained INDEPENDENTLY of
 *    the count queue so a large/failed upload never blocks count sync (Req 16.9).
 *  - `drafts`     — in-progress (not yet submitted) count forms.
 *  - `cache`      — read models cached for offline display (e.g. today route).
 */

/** Lifecycle state of a queued entry (mirrors `@bls/shared` SyncState). */
export type SyncEntryState = 'PENDING' | 'APPLIED' | 'CONFLICT' | 'FAILED';

/** A queued offline count submission awaiting synchronization. */
export interface CountQueueEntry {
  /** Primary key — the client-generated idempotency key (Req 16.1). */
  id: string;
  idempotencyKey: string;
  /** Recorded UTC timestamp (ISO-8601); drives ascending drain order (Req 16.2). */
  recordedAt: string;
  /** When the entry was placed on the queue (ISO-8601) — stable drain tiebreak. */
  enqueuedAt: string;
  state: SyncEntryState;
  /** Number of synchronization attempts that have failed transiently (Req 16.6). */
  retries: number;
  /** Captured base version token of the target record, null for creates (Req 16.7). */
  baseVersion: number | null;
  /** The wire payload applied by `POST /sync`. */
  payload: SyncEntry;
  /** Media ids this count entry references (uploaded via the media queue — Req 16.9). */
  mediaRefs: string[];
  /** Last error code/message surfaced for a CONFLICT/FAILED entry. */
  lastError?: string;
}

/** Lifecycle state of a queued media upload. */
export type MediaUploadState = 'PENDING' | 'UPLOADING' | 'UPLOADED' | 'FAILED';

/** A queued resumable media upload (photo/signature), independent of counts. */
export interface MediaQueueEntry {
  /** Primary key — the media id the count entry references. */
  id: string;
  clientId: string;
  kind: 'PHOTO' | 'SIGNATURE';
  contentType: string;
  /** The captured bytes to upload. */
  blob: Blob;
  state: MediaUploadState;
  retries: number;
  /** Resumable signed upload URL + object path, once issued. */
  uploadUrl?: string;
  gcsObject?: string;
  lastError?: string;
}

/** An in-progress count form not yet enqueued for sync. */
export interface DraftRecord {
  id: string;
  clientId: string;
  updatedAt: string;
  data: unknown;
}

/** A cached read model for offline display. */
export interface CacheRecord {
  key: string;
  cachedAt: string;
  value: unknown;
}

interface BlsOfflineDb extends DBSchema {
  countQueue: {
    key: string;
    value: CountQueueEntry;
    indexes: { 'by-recordedAt': string; 'by-state': string };
  };
  mediaQueue: {
    key: string;
    value: MediaQueueEntry;
    indexes: { 'by-state': string };
  };
  drafts: { key: string; value: DraftRecord };
  cache: { key: string; value: CacheRecord };
}

export const DB_NAME = 'bls-offline';
export const DB_VERSION = 1;

export const COUNT_QUEUE = 'countQueue';
export const MEDIA_QUEUE = 'mediaQueue';
export const DRAFTS = 'drafts';
export const CACHE = 'cache';

let dbPromise: Promise<IDBPDatabase<BlsOfflineDb>> | null = null;

/**
 * Open (creating on first use) the shared offline database. The schema is
 * created in the `upgrade` callback so all four stores + their indexes exist
 * before any read/write.
 */
export function getDb(): Promise<IDBPDatabase<BlsOfflineDb>> {
  if (!dbPromise) {
    dbPromise = openDB<BlsOfflineDb>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(COUNT_QUEUE)) {
          const store = db.createObjectStore(COUNT_QUEUE, { keyPath: 'id' });
          store.createIndex('by-recordedAt', 'recordedAt');
          store.createIndex('by-state', 'state');
        }
        if (!db.objectStoreNames.contains(MEDIA_QUEUE)) {
          const store = db.createObjectStore(MEDIA_QUEUE, { keyPath: 'id' });
          store.createIndex('by-state', 'state');
        }
        if (!db.objectStoreNames.contains(DRAFTS)) {
          db.createObjectStore(DRAFTS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(CACHE)) {
          db.createObjectStore(CACHE, { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
}

/** Reset the cached connection (used by tests). */
export function __resetDbForTests(): void {
  dbPromise = null;
}
