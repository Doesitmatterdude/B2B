/**
 * Object-storage port (design "Media Storage and Access Control", Req 21).
 *
 * The media module depends on this ABSTRACTION rather than a concrete GCS
 * client, so the upload/signed-URL flow is unit-testable without a real bucket
 * (a deterministic in-memory fake is injected in tests) and the production GCS
 * implementation can be swapped or hardened (bounded TTLs, real signing) in M7
 * without touching {@link MediaService}.
 */

/** A resumable signed UPLOAD url the client streams bytes to directly (Req 21.1). */
export interface ResumableUploadUrl {
  uploadUrl: string;
  expiresAt: Date;
}

/** A bounded-TTL signed READ url for a stored object (Req 21.2, 21.4). */
export interface SignedReadUrl {
  url: string;
  expiresAt: Date;
}

export interface StoragePort {
  /** Issue a resumable signed upload URL for a not-yet-uploaded object. */
  createResumableUploadUrl(input: {
    object: string;
    contentType: string;
    ttlSeconds: number;
  }): Promise<ResumableUploadUrl>;

  /** Issue a bounded-TTL signed read URL for an existing private object. */
  createSignedReadUrl(input: {
    object: string;
    ttlSeconds: number;
  }): Promise<SignedReadUrl>;
}

/** DI token for the {@link StoragePort}. */
export const STORAGE_PORT = Symbol('STORAGE_PORT');
