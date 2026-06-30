import { z } from 'zod';
import { LotStatus } from '../enums';
import { idempotencyKey, uuid, versionToken } from './common';
import { stage1SubmissionSchema } from './count.schema';

/**
 * Offline synchronization schemas (Requirement 16). Shared between the worker
 * PWA offline queue and the API `POST /sync` endpoint so the wire contract for
 * a synchronized entry never drifts.
 *
 * An offline entry is one of two operations:
 *
 *  - `CREATE_LOT` — an offline Stage 1 pickup. It carries the captured
 *    {@link stage1SubmissionSchema} and is deduped server-side by
 *    `(tenantId, idempotencyKey)` so replaying it any number of times produces
 *    exactly one Lot (idempotence — Req 8.9, 16.3, 16.4).
 *  - `UPDATE_LOT` — a versioned mutation of an EXISTING lot (the
 *    forward-compatible Stage 4 / re-count path). It captures the `baseVersion`
 *    the entry was derived from; the server applies it only when that base
 *    version still matches the current server version (optimistic concurrency —
 *    Req 16.7, 16.8).
 *
 * Every entry carries a recorded UTC timestamp (`recordedAt`) so the client
 * drains its queue in ascending timestamp order (Req 16.2).
 */

/** The outcome of applying a single offline entry. */
export const syncOutcome = z.enum(['APPLIED', 'REPLAYED']);
export type SyncOutcome = z.infer<typeof syncOutcome>;

/** Offline Stage 1 pickup create entry (idempotent by idempotency key). */
export const syncCreateLotEntrySchema = z.object({
  op: z.literal('CREATE_LOT'),
  idempotencyKey,
  recordedAt: z.string().datetime(), // UTC ISO-8601 (Req 16.2)
  submission: stage1SubmissionSchema,
});
export type SyncCreateLotEntry = z.infer<typeof syncCreateLotEntrySchema>;

/**
 * Versioned lot-update entry (forward-compatible Stage 4 / re-count). Carries
 * the `baseVersion` captured offline for optimistic-concurrency checking
 * (Req 16.7, 16.8).
 */
export const syncUpdateLotEntrySchema = z.object({
  op: z.literal('UPDATE_LOT'),
  idempotencyKey,
  recordedAt: z.string().datetime(),
  lotId: uuid,
  baseVersion: versionToken,
  deliveredPending: z.boolean().optional(),
  blocked: z.boolean().optional(),
});
export type SyncUpdateLotEntry = z.infer<typeof syncUpdateLotEntrySchema>;

/** A single synchronized offline entry (discriminated by `op`). */
export const syncEntrySchema = z.discriminatedUnion('op', [
  syncCreateLotEntrySchema,
  syncUpdateLotEntrySchema,
]);
export type SyncEntry = z.infer<typeof syncEntrySchema>;

/** The result of applying (or idempotently replaying) one entry. */
export const syncResultSchema = z.object({
  idempotencyKey,
  outcome: syncOutcome,
  lotId: uuid,
  version: versionToken,
  status: LotStatus,
});
export type SyncResult = z.infer<typeof syncResultSchema>;
