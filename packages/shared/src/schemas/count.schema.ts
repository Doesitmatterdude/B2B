import { z } from 'zod';
import {
  ClientType,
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
 *
 * Each line is matched to the lot's existing `LotItem` (created at Stage 1) by
 * its `(itemTypeId, bagId)` pair; `quantity` is the Tagger's recount. Any
 * per-item difference from the Stage 1 expected value MUST be covered by a
 * `discrepancies` entry classified Missing/Extra/Unknown/Found (Req 9.3), and
 * every `defects` entry MUST carry a DefectKind + an attached photo (Req 9.4).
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

/** A per-item Stage 2 roll-up line returned with a tagged lot. */
export const stage2ItemSummarySchema = z.object({
  itemTypeId: uuid,
  bagId: uuid.nullable(),
  stage2Count: z.number().int().min(0),
});
export type Stage2ItemSummary = z.infer<typeof stage2ItemSummarySchema>;

/**
 * Result of an accepted (or idempotently replayed) Stage 2 submission. When no
 * discrepancy is recorded the lot advances to TAGGED (Req 9.5); when a
 * discrepancy is recorded the lot stays COLLECTED + `blocked` and the TAGGED
 * transition is withheld until Admin acknowledgement (Req 9.7, 12.3).
 */
export const stage2ResultSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  blocked: z.boolean(),
  version: versionToken,
  grandTotal: z.number().int().min(0),
  items: z.array(stage2ItemSummarySchema),
  /** True when one or more classified discrepancies were recorded. */
  hasDiscrepancy: z.boolean(),
  /** True when this response replayed an already-applied submission. */
  deduped: z.boolean(),
});
export type Stage2Result = z.infer<typeof stage2ResultSchema>;

/**
 * One row of the Tagger's expected-vs-actual view for a lot (Req 9.2): the
 * Stage 1 `expected` value alongside the (possibly null) recorded Stage 2 count.
 */
export const taggingExpectedItemSchema = z.object({
  itemTypeId: uuid,
  bagId: uuid.nullable(),
  expected: z.number().int().min(0),
  stage2Count: z.number().int().min(0).nullable(),
});
export type TaggingExpectedItem = z.infer<typeof taggingExpectedItemSchema>;

/** The Tagger tagging-count view for a single lot (Req 9.2, 9.6). */
export const taggingLotViewSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  blocked: z.boolean(),
  version: versionToken,
  items: z.array(taggingExpectedItemSchema),
});
export type TaggingLotView = z.infer<typeof taggingLotViewSchema>;

/** A row in the Tagger incoming queue — lots awaiting tagging (Req 9.1). */
export const taggingQueueItemSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  blocked: z.boolean(),
  stage1At: z.string().datetime().nullable(),
  itemCount: z.number().int().min(0),
});
export type TaggingQueueItem = z.infer<typeof taggingQueueItemSchema>;

/**
 * A classified missing/extra flag recorded at Stage 3. Unlike the Stage 2
 * discrepancy line, a Stage 3 flag carries a `photoMediaId` and a `note` because
 * Req 10.7/10.8 require a reason + note (<=500) + at least one photo when a
 * Packer flags an item Missing or damaged. Both are modelled optional here so
 * the server can reject a flag missing either field with field-level detail
 * (VALIDATION_FAILED) rather than a generic schema failure.
 */
export const stage3DiscrepancyLineSchema = discrepancyLineSchema.extend({
  photoMediaId: uuid.optional(),
});
export type Stage3DiscrepancyLine = z.infer<typeof stage3DiscrepancyLineSchema>;

/**
 * Stage 3 packing submission (Requirements 10.*). Missing/damaged flags require
 * a reason + note + photo (Requirement 10.7, 10.8) — enforced at the service
 * boundary so entered values are retained on rejection.
 */
export const stage3SubmissionSchema = z.object({
  baseVersion: versionToken,
  idempotencyKey,
  recordedAt: z.string().datetime(),
  lines: z.array(countLineWithQtySchema).min(1),
  discrepancies: z.array(stage3DiscrepancyLineSchema).default([]),
  defects: z.array(defectLineSchema).default([]),
});
export type Stage3Submission = z.infer<typeof stage3SubmissionSchema>;

/** A shortfall classification at delivery (Requirement 11.4). */
export const pendingLineSchema = countLineSchema.extend({
  kind: PendingKind, // MISSING | DEFERRED
  quantity: z.number().int().min(1).max(999_999),
});

/**
 * Stage 4 delivery submission (Requirements 11.*, 16.1). Carries an idempotency
 * key and a base `version` token for offline sync.
 *
 * `gps` and `signatureMediaId` are modelled as nullish here so the server can
 * reject a submission that omits either with the precise `GPS_REQUIRED` /
 * `SIGNATURE_REQUIRED` error while RETAINING the entered count values (Req 11.3)
 * — mirroring the Stage 1 pickup schema — rather than failing generic schema
 * validation. The web delivery flow still blocks submit until both are captured.
 */
export const stage4SubmissionSchema = z.object({
  baseVersion: versionToken,
  idempotencyKey,
  recordedAt: z.string().datetime(),
  gps: geoPoint.nullish(), // server enforces GPS_REQUIRED (Req 11.3)
  signatureMediaId: uuid.nullish(), // server enforces SIGNATURE_REQUIRED (Req 11.3)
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

// ── Stage 2 tagging classification helpers (shared by server + UI + PBT) ──────

/** Stable key for a per-item (and per-bag) count cell across stages. */
export function countCellKey(
  itemTypeId: string,
  bagId: string | null | undefined,
): string {
  return bagId ? `${itemTypeId}__${bagId}` : itemTypeId;
}

/** A minimal per-item line carrying its identity + recorded quantity. */
export interface ClassifiableLine {
  itemTypeId: string;
  bagId?: string | null;
  quantity: number;
}

/** A minimal classified-difference entry (Discrepancy) for coverage checks. */
export interface ClassificationEntry {
  itemTypeId: string;
  bagId?: string | null;
}

/**
 * Stage 2 difference-classification rule (Requirement 9.3): every per-item line
 * whose recorded Stage 2 quantity differs from its Stage 1 `expected` value MUST
 * be covered by a classified discrepancy entry for the same `(itemTypeId, bagId)`
 * cell. Returns the cell keys of any UNCLASSIFIED differences (empty ⇒ valid).
 *
 * Pure and shared so the Tagger UI can pre-flag unclassified differences and the
 * server can reject them identically (design Property 10 neighbourhood, Req 9.3).
 */
export function unclassifiedDifferenceKeys(
  lines: readonly ClassifiableLine[],
  expectedByCell: Readonly<Record<string, number>>,
  classifications: readonly ClassificationEntry[],
): string[] {
  const classified = new Set(
    classifications.map((c) => countCellKey(c.itemTypeId, c.bagId)),
  );
  const unclassified: string[] = [];
  for (const line of lines) {
    const key = countCellKey(line.itemTypeId, line.bagId);
    const expected = expectedByCell[key] ?? 0;
    if (line.quantity !== expected && !classified.has(key)) {
      unclassified.push(key);
    }
  }
  return unclassified;
}


/** A classified shortfall entry (PendingItem) carrying its kind + quantity. */
export interface ShortfallClassification {
  itemTypeId: string;
  bagId?: string | null;
  quantity: number;
}

/**
 * Stage 4 shortfall-classification rule (Requirement 11.4): every per-item line
 * whose recorded Stage 4 quantity is BELOW its Stage 3 reference is a shortfall
 * that MUST be fully classified (as Missing or Deferred) for the same
 * `(itemTypeId, bagId)` cell — the sum of classified quantities for the cell
 * must equal the cell's shortfall `max(reference - stage4, 0)`. Returns the cell
 * keys whose shortfall is NOT exactly classified (under-, over-, or un-classified),
 * including any classification that references a cell with no shortfall. Empty ⇒
 * valid.
 *
 * Pure and shared so the delivery UI can pre-flag unclassified shortfalls and the
 * server can reject them identically (design Property 14, Req 11.4).
 */
export function unclassifiedShortfallKeys(
  lines: readonly ClassifiableLine[],
  referenceByCell: Readonly<Record<string, number>>,
  classifications: readonly ShortfallClassification[],
): string[] {
  const classifiedByCell = new Map<string, number>();
  for (const c of classifications) {
    const key = countCellKey(c.itemTypeId, c.bagId);
    classifiedByCell.set(key, (classifiedByCell.get(key) ?? 0) + c.quantity);
  }

  const result: string[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const key = countCellKey(line.itemTypeId, line.bagId);
    seen.add(key);
    const reference = referenceByCell[key] ?? 0;
    const shortfall = Math.max(reference - line.quantity, 0);
    const classified = classifiedByCell.get(key) ?? 0;
    if (classified !== shortfall) result.push(key);
  }
  // A classification for a cell with no matching shortfall line is invalid too.
  for (const key of classifiedByCell.keys()) {
    if (!seen.has(key)) result.push(key);
  }
  return result;
}


// ── Stage 3 packing: Packer queue, reconciliation view, and result ────────────

/**
 * A row in the Packer queue (Req 10.1): lots with status IRONED, ordered with
 * Hotel-client lots first and all other clients after, each group by earliest
 * Stage 1 timestamp. `clientType` powers the Hotel-first grouping in the UI.
 */
export const packerQueueItemSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  clientType: ClientType,
  status: LotStatus,
  blocked: z.boolean(),
  stage1At: z.string().datetime().nullable(),
  itemCount: z.number().int().min(0),
});
export type PackerQueueItem = z.infer<typeof packerQueueItemSchema>;

/**
 * One row of the Packer's three-way reconciliation view (Req 10.2, 10.3, 10.4):
 * Stage 1/2/3 counts side by side with the per-item net shortfall and the two
 * stage-interval attribution quantities.
 */
export const reconciliationItemSchema = z.object({
  itemTypeId: uuid,
  bagId: uuid.nullable(),
  stage1: z.number().int().min(0),
  stage2: z.number().int().min(0),
  stage3: z.number().int().min(0),
  netShortfall: z.number().int().min(0),
  pickupToTagging: z.number().int().min(0),
  taggingToPacking: z.number().int().min(0),
});
export type ReconciliationItem = z.infer<typeof reconciliationItemSchema>;

/** Per-bag net-shortfall roll-up for Hostel/PG lots with active bags (Req 10.5). */
export const reconciliationBagShortfallSchema = z.object({
  bagId: uuid,
  netShortfall: z.number().int().min(0),
});
export type ReconciliationBagShortfall = z.infer<
  typeof reconciliationBagShortfallSchema
>;

/**
 * The Packer's reconciliation view for a single lot (Req 10.2-10.6): per-item
 * side-by-side counts + net shortfall + attribution, the lot totals, the per-bag
 * roll-up, and the resolved Shortfall_Threshold with whether the lot net
 * shortfall currently exceeds it (would auto-create an Investigation).
 */
export const packingReconciliationViewSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  blocked: z.boolean(),
  version: versionToken,
  items: z.array(reconciliationItemSchema),
  lotNetShortfall: z.number().int().min(0),
  pickupToTaggingTotal: z.number().int().min(0),
  taggingToPackingTotal: z.number().int().min(0),
  perBag: z.array(reconciliationBagShortfallSchema),
  shortfallThreshold: z.number().int().min(0),
  exceedsThreshold: z.boolean(),
});
export type PackingReconciliationView = z.infer<
  typeof packingReconciliationViewSchema
>;

/** A per-item Stage 3 roll-up line returned with a packed lot. */
export const stage3ItemSummarySchema = z.object({
  itemTypeId: uuid,
  bagId: uuid.nullable(),
  stage3Count: z.number().int().min(0),
});
export type Stage3ItemSummary = z.infer<typeof stage3ItemSummarySchema>;

/**
 * Result of an accepted (or idempotently replayed) Stage 3 submission. When no
 * discrepancy is recorded the lot advances IRONED -> PACKED (Req 10.9); when a
 * discrepancy is recorded the lot is `blocked` and the PACKED transition is
 * withheld until Admin acknowledgement (Req 12.3). `netShortfall` is the lot net
 * shortfall and `investigationCreated` reports whether the threshold rule
 * auto-created an Investigation (Req 10.6).
 */
export const stage3ResultSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  blocked: z.boolean(),
  version: versionToken,
  grandTotal: z.number().int().min(0),
  items: z.array(stage3ItemSummarySchema),
  netShortfall: z.number().int().min(0),
  hasDiscrepancy: z.boolean(),
  investigationCreated: z.boolean(),
  deduped: z.boolean(),
});
export type Stage3Result = z.infer<typeof stage3ResultSchema>;



// ── Stage 4 delivery: reference view, result, and pending items ───────────────

/**
 * One row of the Delivery_Boy's delivery-count view (Req 11.1): the read-only
 * Stage 3 reference quantity pre-filled per item alongside its identity, so the
 * worker counts returned items against what was packed out.
 */
export const deliveryReferenceItemSchema = z.object({
  itemTypeId: uuid,
  bagId: uuid.nullable(),
  /** Read-only Stage 3 reference pre-fill (Req 11.1). */
  stage3Reference: z.number().int().min(0),
});
export type DeliveryReferenceItem = z.infer<typeof deliveryReferenceItemSchema>;

/** The Delivery_Boy's delivery-count view for a single lot (Req 11.1). */
export const deliveryLotViewSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  blocked: z.boolean(),
  version: versionToken,
  deliveredPending: z.boolean(),
  items: z.array(deliveryReferenceItemSchema),
});
export type DeliveryLotView = z.infer<typeof deliveryLotViewSchema>;

/** A per-item Stage 4 roll-up line returned with a delivered lot. */
export const stage4ItemSummarySchema = z.object({
  itemTypeId: uuid,
  bagId: uuid.nullable(),
  stage4Count: z.number().int().min(0),
});
export type Stage4ItemSummary = z.infer<typeof stage4ItemSummarySchema>;

/**
 * A pending (Missing or Deferred) item recorded after a Stage 4 shortfall
 * (Req 11.4, 11.6). The lot stays DELIVERED-with-pending until every such item
 * is resolved (Req 11.7).
 */
export const pendingItemSummarySchema = z.object({
  pendingItemId: uuid,
  itemTypeId: uuid,
  bagId: uuid.nullable(),
  kind: PendingKind,
  quantity: z.number().int().min(1),
  resolved: z.boolean(),
});
export type PendingItemSummary = z.infer<typeof pendingItemSummarySchema>;

/**
 * Result of an accepted (or idempotently replayed) Stage 4 submission. When every
 * per-item Stage 4 count equals its Stage 3 reference the lot transitions to
 * DELIVERED (Req 11.5); when one or more items are classified Missing/Deferred the
 * lot is DELIVERED with `deliveredPending` set (DELIVERED-with-pending — Req 11.6)
 * and the listed `pendingItems` block COMPLETED until resolved (Req 11.7, 13.5).
 */
export const stage4ResultSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  blocked: z.boolean(),
  version: versionToken,
  deliveredPending: z.boolean(),
  grandTotal: z.number().int().min(0),
  items: z.array(stage4ItemSummarySchema),
  pendingItems: z.array(pendingItemSummarySchema),
  /** True when this response replayed an already-applied submission. */
  deduped: z.boolean(),
});
export type Stage4Result = z.infer<typeof stage4ResultSchema>;

/**
 * Result of resolving a pending item (Req 11.7). When the resolved item was the
 * last outstanding Missing/Deferred item on a DELIVERED-with-pending lot, the lot
 * transitions to COMPLETED (`completed = true`) and `deliveredPending` clears.
 */
export const resolvePendingResultSchema = z.object({
  lotId: uuid,
  status: LotStatus,
  deliveredPending: z.boolean(),
  version: versionToken,
  pendingItems: z.array(pendingItemSummarySchema),
  /** True when this resolution drove the lot to COMPLETED (Req 11.7). */
  completed: z.boolean(),
});
export type ResolvePendingResult = z.infer<typeof resolvePendingResultSchema>;
