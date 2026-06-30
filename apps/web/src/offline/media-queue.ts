import type { MediaFile, UploadUrlResponse } from '@bls/shared';
import { api } from '@/lib/api-client';
import {
  getDb,
  MEDIA_QUEUE,
  type MediaQueueEntry,
  type MediaUploadState,
} from './db';

/**
 * Independent resumable media-upload queue (Requirement 16.9, 21.1).
 *
 * Photos and signatures are uploaded directly to GCS via resumable signed
 * upload URLs on a queue that is DECOUPLED from the count-data queue, so a large
 * or failing media upload never blocks count synchronization. A count entry
 * references its media by id; the count can sync even while its media is still
 * uploading.
 *
 * The media queue retries on its own bounded schedule, mirroring the count
 * queue's retry bound (Req 16.6) but on a separate counter.
 */

/** Maximum media-upload retries before requiring manual intervention. */
export const MAX_MEDIA_RETRIES = 5;

/** Enqueue a captured media blob for independent upload (Req 16.9). */
export async function enqueueMedia(
  input: Pick<
    MediaQueueEntry,
    'id' | 'clientId' | 'kind' | 'contentType' | 'blob'
  >,
): Promise<MediaQueueEntry> {
  const entry: MediaQueueEntry = {
    ...input,
    state: 'PENDING',
    retries: 0,
  };
  const db = await getDb();
  await db.put(MEDIA_QUEUE, entry);
  return entry;
}

/** Persist a media entry's next state. */
async function save(entry: MediaQueueEntry): Promise<void> {
  const db = await getDb();
  await db.put(MEDIA_QUEUE, entry);
}

/** Media entries still needing upload (PENDING or a previously-interrupted UPLOADING). */
export async function pendingMedia(): Promise<MediaQueueEntry[]> {
  const db = await getDb();
  const all = await db.getAll(MEDIA_QUEUE);
  return all.filter((m) => m.state === 'PENDING' || m.state === 'UPLOADING');
}

/**
 * Upload a single media entry through the resumable signed-URL flow (Req 21.1):
 *  1. request a resumable signed upload URL,
 *  2. stream the bytes directly to the private bucket, then
 *  3. register the uploaded object as a {@link MediaFile}.
 *
 * Returns the next state. A transient failure increments the retry counter and,
 * once it reaches {@link MAX_MEDIA_RETRIES}, marks the entry FAILED — never
 * affecting the count queue (Req 16.9).
 */
export async function uploadOne(
  entry: MediaQueueEntry,
): Promise<MediaQueueEntry> {
  try {
    const issued = await api.post<UploadUrlResponse>('/media/upload-url', {
      clientId: entry.clientId,
      kind: entry.kind,
      contentType: entry.contentType,
    });

    await fetch(issued.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': entry.contentType },
      body: entry.blob,
    });

    await api.post<MediaFile>('/media', {
      clientId: entry.clientId,
      kind: entry.kind,
      gcsObject: issued.gcsObject,
      contentType: entry.contentType,
      sizeBytes: entry.blob.size,
    });

    const next: MediaQueueEntry = {
      ...entry,
      state: 'UPLOADED',
      gcsObject: issued.gcsObject,
      uploadUrl: issued.uploadUrl,
      lastError: undefined,
    };
    await save(next);
    return next;
  } catch (error) {
    const retries = entry.retries + 1;
    const state: MediaUploadState =
      retries >= MAX_MEDIA_RETRIES ? 'FAILED' : 'PENDING';
    const next: MediaQueueEntry = {
      ...entry,
      retries,
      state,
      lastError: error instanceof Error ? error.message : 'upload failed',
    };
    await save(next);
    return next;
  }
}

/**
 * Drain the media queue independently of count sync (Req 16.9). Uploads every
 * still-pending media entry once; callers re-invoke on reconnect / retry ticks.
 */
export async function drainMediaQueue(): Promise<void> {
  const pending = await pendingMedia();
  for (const entry of pending) {
    await uploadOne(entry);
  }
}
