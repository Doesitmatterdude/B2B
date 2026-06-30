/**
 * Pure media-access policy helpers (Req 21.3, 21.4). Kept side-effect free so
 * the content-type allowlist, size limit, and signed-URL TTL bounding are
 * unit-testable in isolation; {@link MediaService} owns the I/O (Settings
 * resolution, storage port, persistence) and delegates each decision here.
 */

/**
 * Hard upper bound on a signed-URL TTL (seconds). Even if an Admin configures a
 * larger `SIGNED_URL_TTL_SECONDS` Setting, issued URLs are capped here so a
 * private object is never reachable for longer than this window (Req 21.4). One
 * hour is generous for a resumable upload yet keeps exposure bounded.
 */
export const MAX_SIGNED_URL_TTL_SECONDS = 3600;

/** Lower bound on a signed-URL TTL (seconds): a URL must be usable at all. */
export const MIN_SIGNED_URL_TTL_SECONDS = 1;

/**
 * Clamp a requested signed-URL TTL into `[MIN, MAX]` (Req 21.4). A non-finite or
 * non-positive request collapses to the minimum; an oversized request is capped
 * to the maximum, so issued URLs always carry a bounded, sane lifetime.
 */
export function boundSignedUrlTtlSeconds(requestedSeconds: number): number {
  if (!Number.isFinite(requestedSeconds) || requestedSeconds < MIN_SIGNED_URL_TTL_SECONDS) {
    return MIN_SIGNED_URL_TTL_SECONDS;
  }
  return Math.min(Math.floor(requestedSeconds), MAX_SIGNED_URL_TTL_SECONDS);
}

/**
 * Is `contentType` within the configured allowlist (Req 21.3)? Comparison is
 * case-insensitive and tolerant of a `; charset=...` parameter suffix.
 */
export function isContentTypeAllowed(
  contentType: string,
  allowed: readonly string[],
): boolean {
  const normalized = contentType.split(';')[0].trim().toLowerCase();
  return allowed.some((a) => a.trim().toLowerCase() === normalized);
}

/** Is `sizeBytes` within the configured maximum (inclusive) (Req 21.3)? */
export function isWithinMaxSize(sizeBytes: number, maxBytes: number): boolean {
  return Number.isFinite(sizeBytes) && sizeBytes >= 0 && sizeBytes <= maxBytes;
}

/**
 * Has a signed URL whose absolute expiry is `expiresAtMs` expired as of
 * `nowMs`? Used to reject access through an expired signed URL (Req 21.4).
 */
export function isSignedUrlExpired(expiresAtMs: number, nowMs: number): boolean {
  return !Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs;
}
