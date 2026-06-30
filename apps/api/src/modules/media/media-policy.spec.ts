import {
  MAX_SIGNED_URL_TTL_SECONDS,
  MIN_SIGNED_URL_TTL_SECONDS,
  boundSignedUrlTtlSeconds,
  isContentTypeAllowed,
  isSignedUrlExpired,
  isWithinMaxSize,
} from './media-policy';

/** Unit tests for the pure media-policy helpers (task 28.2, Req 21.3, 21.4). */
describe('media-policy', () => {
  describe('boundSignedUrlTtlSeconds', () => {
    it('passes through an in-range TTL (floored)', () => {
      expect(boundSignedUrlTtlSeconds(300)).toBe(300);
      expect(boundSignedUrlTtlSeconds(300.9)).toBe(300);
    });
    it('caps an excessive TTL to the maximum', () => {
      expect(boundSignedUrlTtlSeconds(86_400)).toBe(MAX_SIGNED_URL_TTL_SECONDS);
    });
    it('raises a too-small / invalid TTL to the minimum', () => {
      expect(boundSignedUrlTtlSeconds(0)).toBe(MIN_SIGNED_URL_TTL_SECONDS);
      expect(boundSignedUrlTtlSeconds(-5)).toBe(MIN_SIGNED_URL_TTL_SECONDS);
      expect(boundSignedUrlTtlSeconds(Number.NaN)).toBe(MIN_SIGNED_URL_TTL_SECONDS);
    });
  });

  describe('isContentTypeAllowed', () => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    it('accepts an allowlisted type (case-insensitive, charset-tolerant)', () => {
      expect(isContentTypeAllowed('image/png', allowed)).toBe(true);
      expect(isContentTypeAllowed('IMAGE/PNG', allowed)).toBe(true);
      expect(isContentTypeAllowed('image/jpeg; charset=binary', allowed)).toBe(true);
    });
    it('rejects a non-allowlisted type', () => {
      expect(isContentTypeAllowed('application/pdf', allowed)).toBe(false);
      expect(isContentTypeAllowed('text/html', allowed)).toBe(false);
    });
  });

  describe('isWithinMaxSize', () => {
    it('accepts sizes up to and including the max', () => {
      expect(isWithinMaxSize(0, 100)).toBe(true);
      expect(isWithinMaxSize(100, 100)).toBe(true);
    });
    it('rejects sizes over the max or invalid sizes', () => {
      expect(isWithinMaxSize(101, 100)).toBe(false);
      expect(isWithinMaxSize(-1, 100)).toBe(false);
      expect(isWithinMaxSize(Number.NaN, 100)).toBe(false);
    });
  });

  describe('isSignedUrlExpired', () => {
    it('treats a past/equal expiry as expired', () => {
      expect(isSignedUrlExpired(1_000, 1_000)).toBe(true);
      expect(isSignedUrlExpired(999, 1_000)).toBe(true);
    });
    it('treats a future expiry as valid', () => {
      expect(isSignedUrlExpired(2_000, 1_000)).toBe(false);
    });
  });
});
