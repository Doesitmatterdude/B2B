import { z } from 'zod';

/**
 * Shared primitive schemas reused across the domain schemas.
 */

/** UUID v4 identifier. */
export const uuid = z.string().uuid();

/**
 * A per-item count value. Stored as a non-negative integer 0..999,999
 * (Requirement 7.5). Note: Stage 1 per-item entry additionally caps at 9,999
 * (Requirement 8.8) — enforced in the count schema, not here.
 */
export const countQuantity = z
  .number()
  .int()
  .min(0)
  .max(999_999);

/** GPS coordinate pair captured at pickup/delivery (Requirements 8.3, 11.2). */
export const geoPoint = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export type GeoPoint = z.infer<typeof geoPoint>;

/**
 * Client-generated idempotency key attached to count submissions / offline
 * entries so repeated application creates at most one record
 * (Requirements 8.9, 16.1, 16.3).
 */
export const idempotencyKey = z.string().uuid();

/**
 * Optimistic-concurrency Version Token (Requirements 16.7, 16.8). An offline
 * entry captures the `baseVersion` of the server record it derived from; on sync
 * the server compares it to the current version and rejects mismatches.
 */
export const versionToken = z.number().int().min(0);

/** Standard pagination query parameters. */
export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type Pagination = z.infer<typeof pagination>;
