import { z } from 'zod';
import {
  DiscrepancyKind,
  DefectKind,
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
 * Stub skeleton for M0 — the syncable Stage 1 / Stage 4 payloads carry an
 * `idempotencyKey` and a base `version` token (Requirements 16.3, 16.7). Stage 1
 * per-item counts additionally cap at 9,999 (Requirement 8.8).
 */

/** A single per-item line within a count submission. */
export const countLineSchema = z.object({
  itemTypeId: uuid,
  /** Optional bag association for Hostel/PG bag-grouped counts (Req 7.5, 9.6). */
  bagId: uuid.nullish(),
});

/** Stage 1 per-item line: integer 0..9,999 (Requirement 8.8). */
export const stage1LineSchema = countLineSchema.extend({
  quantity: z.number().int().min(0).max(9_999),
});

/** Generic per-item line: integer 0..999,999 (Requirement 7.5). */
export const countLineWithQtySchema = countLineSchema.extend({
  quantity: z.number().int().min(0).max(999_999),
});

/**
 * Stage 1 pickup submission (Requirements 8.*, 16.1). Requires a client digital
 * signature and GPS; carries an idempotency key for offline-safe creation.
 */
export const stage1SubmissionSchema = z.object({
  clientId: uuid,
  idempotencyKey,
  recordedAt: z.string().datetime(), // UTC ISO-8601 (Requirement 8.3)
  gps: geoPoint,
  signatureMediaId: uuid, // required (Requirement 8.4)
  photoMediaId: uuid.nullish(), // optional pickup photo (Requirement 8.6)
  lines: z.array(stage1LineSchema).min(1),
});
export type Stage1Submission = z.infer<typeof stage1SubmissionSchema>;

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
