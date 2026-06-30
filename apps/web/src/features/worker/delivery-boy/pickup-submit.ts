import {
  stage1SubmissionSchema,
  type GeoPoint,
  type Stage1Result,
} from '@bls/shared';
import type { PickupLine } from '@/components/count-grid';
import type { CapturedPhoto } from '@/components/photo-capture';
import { api } from '@/lib/api-client';
import { dataUrlToBlob, uploadMedia } from '@/lib/media-upload';

/** Everything the pickup flow has captured, ready to upload + submit. */
export interface PickupCaptured {
  clientId: string;
  idempotencyKey: string;
  recordedAt: string;
  gps: GeoPoint;
  signatureDataUrl: string;
  photo: CapturedPhoto | null;
  lines: PickupLine[];
}

/** Pluggable submit function so the flow is testable without real network I/O. */
export type SubmitPickup = (captured: PickupCaptured) => Promise<Stage1Result>;

/**
 * Default pickup submit (Req 8.*, 16.1): upload the signature (and optional
 * photo) to obtain media ids, validate the assembled payload against the shared
 * Stage 1 schema (so the web and API agree on the wire shape), then POST it with
 * the captured `Idempotency-Key` so a retry/replay dedupes to one lot (Req 8.9).
 */
export const defaultSubmitPickup: SubmitPickup = async (captured) => {
  const signatureBlob = await dataUrlToBlob(captured.signatureDataUrl);
  const signatureMediaId = await uploadMedia({
    clientId: captured.clientId,
    kind: 'SIGNATURE',
    blob: signatureBlob,
    contentType: 'image/png',
  });

  let photoMediaId: string | null = null;
  if (captured.photo) {
    photoMediaId = await uploadMedia({
      clientId: captured.clientId,
      kind: 'PHOTO',
      blob: captured.photo.blob,
      contentType: captured.photo.contentType,
    });
  }

  const submission = stage1SubmissionSchema.parse({
    clientId: captured.clientId,
    idempotencyKey: captured.idempotencyKey,
    recordedAt: captured.recordedAt,
    gps: captured.gps,
    signatureMediaId,
    photoMediaId,
    lines: captured.lines,
  });

  return api.post<Stage1Result>('/lots/stage1', submission, {
    idempotencyKey: captured.idempotencyKey,
  });
};
