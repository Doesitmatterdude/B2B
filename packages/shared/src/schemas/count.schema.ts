import { z } from 'zod';
import {
  DiscrepancyKind,
  DefectKind,
  LotStatus,
  PendingKind,
} from '../enums';
import {
  geoPoint,
  idempotencyKey,
  uuid,
  versionToken,
} from './common';

/**
 * Count payload schemas for the four-stage workflow (Requirements 8-12, 16).
 * The syncable Stage 1 / Stage 4 payloads carry an `idempotencyKey` and a base
 * `version` token (Requirements 16.3, 16.7). Stage 1 per-item counts additionally
 * cap at 9,999 (Requirement 8.8).
 */

/** Inclusive upper bound for a Stage 1 per-item count (Requirement 8.8). */
export const STAGE1_MAX_QUANTITY = 9_999;
/** Inclusive lower bound for any per-item count (Requirements 7.5, 8.8). */
export const COUNT_MIN_QUANTITY = 0;

/** A single per-item line within a count submission. */
export const countLineSchema = z.object({
  itemTypeId: uuid,
  /** Optional bag association for Hostel/PG bag-grouped counts (Req 7.5, 9.6). */
  bagId: uuid.nullish(),
});

/** Stage 1 per-item line: integer 0..9,999 (Requirement 8.8). */
export const stage1LineSchema = countLineSchema.extend({
  quantity: z.number().int().min(COUNT_MIN_QUANTITY).max(STAGE1_MAX_QUANTITY),
});

/** Generic per-item line: integer 0..999,999 (Requirement 7.5). */
export const countLineWithQtySchema = countLineSchema.extend({
  quantity: z.number().int().min(0).max(999_999),
});

/**
 * Stage 1 pickup submission (Requirements 8.*, 16.1). Captures GPS + a client
 * digital signature and carries an idempotency key for offline-safe creation
 * (Req 8.9, 16.1).
 *
 * `signatureMediaId` is modelled as nullish here so the server can reject a
 * submission that omits it with the precise `SIGNATURE_REQUIRED` error while
 * RETAINING the entered count values (Req 8.4) — rather than failing generic
 * schema validation. The web pickup flow still blocks submit until a signature
 * is captured.
 */
export const stage1SubmissionSchema = z.object({
  clientId: uuid,
  idempotencyKey,
  recordedAt: z.string().datetime(), // UTC ISO-8601 (Requirement 8.3)
  gps: geoPoint,
  signatureMediaId: uuid.nullish(), // server enforces SIGNATURE_REQUIRED (Req 8.4)
  photoMediaId: uuid.nullish(), // optional pickup photo (Requirement 8.6)
  lines: z.array(stage1LineSchema).min(1),
});
export type Stage1Submission = z.infer<typeof stage1SubmissionSchema>;

/** A per-item Stage 1 roll-up line returned with a created lot. */
export const lotItemSummarySchema = z.object({
  itemTypeId: uuid,
  bagId: uuid.nullable(),
  stage1Count: z.number().int().min(0),
});
export type LotItemSummary = z.infer<typeof lotItemSummarySchema>;

/**
 * The result of an accepted (or idempotently replayed) Stage 1 submission: the
 * created Lot with its status, optimistic-concurrency version token, per-item
 * roll-up, and computed grand total (Req 8.2, 8.5, 8.9).
 */
export const stage1ResultSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  version: versionToken,
  stage1At: z.string().datetime().nullable(),
  grandTotal: z.number().int().min(0),
  items: z.array(lotItemSummarySchema),
  /** True when this response replayed an existing lot for the idempotency key. */
  deduped: z.boolean(),
});
export type Stage1Result = z.infer<typeof stage1ResultSchema>;

/** A classified difference recorded at Stage 2 (Requirement 9.3). */
export const discrepancyLineSchema = countLineSchema.extend({
  kind: DiscrepancyKind,
  quantity: z.number().int().min(0).max(999_999),
  note: z.string().max(500).optional(),
});

/** A flagged defect (requires classification + photo — Requirement 9.4). */
export const defectLineSchema = countLineSchema.extend({
  kind: DefectKind,
  note: z.string().max(500).optional(),
  photoMediaId: uuid,
});

/**
 * Stage 2 tagging submission (Requirements 9.*). Carries a base `version` token
 * for optimistic-concurrency conflict detection on the target lot (Req 16.7).
 */
export const stage2SubmissionSchema = z.object({
  baseVersion: versionToken,
  idempotencyKey,
  recordedAt: z.string().datetime(),
  lines: z.array(countLineWithQtySchema).min(1),
  discrepancies: z.array(discrepancyLineSchema).default([]),
  defects: z.array(defectLineSchema).default([]),
});
export type Stage2Submission = z.infer<typeof stage2SubmissionSchema>;

/**
 * Stage 3 packing submission (Requirements 10.*). Missing/damaged flags require
 * a reason + photo (Requirement 10.7, 10.8).
 */
export const stage3SubmissionSchema = z.object({
  baseVersion: versionToken,
  idempotencyKey,
  recordedAt: z.string().datetime(),
  lines: z.array(countLineWithQtySchema).min(1),
  discrepancies: z.array(discrepancyLineSchema).default([]),
  defects: z.array(defectLineSchema).default([]),
});
export type Stage3Submission = z.infer<typeof stage3SubmissionSchema>;

/** A shortfall classification at delivery (Requirement 11.4). */
export const pendingLineSchema = countLineSchema.extend({
  kind: PendingKind, // MISSING | DEFERRED
  quantity: z.number().int().min(1).max(999_999),
});

/**
 * Stage 4 delivery submission (Requirements 11.*, 16.1). Requires GPS + client
 * signature; carries an idempotency key and base `version` token for offline sync.
 */
export const stage4SubmissionSchema = z.object({
  baseVersion: versionToken,
  idempotencyKey,
  recordedAt: z.string().datetime(),
  gps: geoPoint, // required (Requirement 11.2, 11.3)
  signatureMediaId: uuid, // required (Requirement 11.2, 11.3)
  lines: z.array(countLineWithQtySchema).min(1),
  pendingItems: z.array(pendingLineSchema).default([]),
});
export type Stage4Submission = z.infer<typeof stage4SubmissionSchema>;


// ── Pure count helpers (shared by the web count grid + server + PBT) ──────────

/** A minimal per-item count line: just the quantity matters for the total. */
export interface CountQuantityLine {
  quantity: number;
}

/**
 * Grand total of a set of per-item count lines (Requirement 8.2, 8.7): the
 * arithmetic sum of every per-item quantity ACROSS ALL bags. Bag-grouped inputs
 * are ordinary lines carrying a `bagId`, so a single sum over all lines yields
 * the grand total whether or not the client uses bags (design Property 6).
 *
 * Pure and side-effect free so the web count grid (live total within 1s — Req
 * 8.2), the server, and the property test all share one definition.
 */
export function countLinesGrandTotal(lines: readonly CountQuantityLine[]): number {
  return lines.reduce((sum, line) => sum + (line.quantity ?? 0), 0);
}

/**
 * Is `value` an acceptable Stage 1 per-item count (Requirement 8.8)? True iff it
 * is an integer in the inclusive range 0..9,999. Any other value (negative,
 * non-integer, or above the cap) is rejected (design Property 7).
 */
export function isValidStage1Quantity(value: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= COUNT_MIN_QUANTITY &&
    value <= STAGE1_MAX_QUANTITY
  );
}
