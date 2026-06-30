import type { MediaFile, MediaKind, UploadUrlResponse } from '@bls/shared';
import { api } from './api-client';

/** Convert a data URL (e.g. a canvas signature PNG) into a Blob for upload. */
export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

export interface UploadMediaInput {
  clientId: string;
  kind: MediaKind;
  blob: Blob;
  contentType: string;
}

/**
 * Upload a captured photo/signature through the media flow (Req 21.1):
 *  1. ask the API for a resumable signed upload URL,
 *  2. stream the bytes directly to private object storage, then
 *  3. register the uploaded object as a `MediaFile`, returning its id.
 *
 * The count submission references the returned media id; in M2 the offline media
 * queue (task 15) will run this independently of the count-data queue so a large
 * or failing upload never blocks count sync (Req 16.9).
 */
export async function uploadMedia(input: UploadMediaInput): Promise<string> {
  const issued = await api.post<UploadUrlResponse>('/media/upload-url', {
    clientId: input.clientId,
    kind: input.kind,
    contentType: input.contentType,
  });

  await fetch(issued.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': input.contentType },
    body: input.blob,
  });

  const media = await api.post<MediaFile>('/media', {
    clientId: input.clientId,
    kind: input.kind,
    gcsObject: issued.gcsObject,
    contentType: input.contentType,
    sizeBytes: input.blob.size,
  });
  return media.id;
}
