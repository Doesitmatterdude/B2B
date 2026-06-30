import { z } from 'zod';
import { MediaKind } from '../enums';
import { uuid } from './common';

/**
 * Media storage schemas (Requirement 21). Shared between the API (DTO
 * validation) and the web app (signature/photo capture upload flow) so the
 * upload + signed-URL contract never drifts.
 *
 * Photos and signatures are stored in a PRIVATE object-storage bucket; clients
 * obtain a resumable signed UPLOAD url, register the uploaded object as a
 * {@link MediaFile} (scoped to a client), and later fetch a bounded-TTL signed
 * READ url (Req 21.1, 21.2). Content-type allowlist + size limits are enforced
 * server-side (the M7 hardening task tightens these from Settings).
 */

/** Image content types accepted for photo / signature uploads (Req 21.3). */
export const ALLOWED_MEDIA_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

/** A media content type known to be allowed. */
export const mediaContentType = z.enum(ALLOWED_MEDIA_CONTENT_TYPES);

/**
 * Request a resumable signed upload URL for a not-yet-uploaded object (Req
 * 21.1). The server mints the private object path and a time-limited signed URL
 * the client streams the bytes to directly.
 */
export const uploadUrlRequestSchema = z.object({
  clientId: uuid,
  kind: MediaKind,
  contentType: mediaContentType,
});
export type UploadUrlRequest = z.infer<typeof uploadUrlRequestSchema>;

/** The issued resumable upload URL + the object path to register afterwards. */
export const uploadUrlResponseSchema = z.object({
  gcsObject: z.string().min(1),
  uploadUrl: z.string().min(1),
  expiresAt: z.string().datetime(),
});
export type UploadUrlResponse = z.infer<typeof uploadUrlResponseSchema>;

/**
 * Register an already-uploaded object as a {@link MediaFile} (Req 21.1). The
 * persisted reference carries the client scope so worker RLS applies.
 */
export const registerMediaSchema = z.object({
  clientId: uuid,
  kind: MediaKind,
  gcsObject: z.string().min(1),
  contentType: mediaContentType,
  sizeBytes: z.number().int().min(1),
});
export type RegisterMedia = z.infer<typeof registerMediaSchema>;

/** A persisted media-file reference returned to callers. */
export const mediaFileSchema = z.object({
  id: uuid,
  clientId: uuid,
  kind: MediaKind,
  contentType: z.string(),
  sizeBytes: z.number().int().min(0),
});
export type MediaFile = z.infer<typeof mediaFileSchema>;

/** A bounded-TTL signed READ url for a stored media file (Req 21.2, 21.4). */
export const signedUrlResponseSchema = z.object({
  url: z.string().min(1),
  expiresAt: z.string().datetime(),
});
export type SignedUrlResponse = z.infer<typeof signedUrlResponseSchema>;
