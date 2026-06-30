import { z } from 'zod';
import { DiscrepancyKind, DefectKind } from '../enums';
import { uuid } from './common';

/**
 * Discrepancy & defect schemas (Requirements 9, 10, 12).
 *
 * A Discrepancy classifies a per-item difference between adjacent count stages
 * as Missing/Extra/Unknown/Found (Req 9.3). A Defect flags a damage condition
 * (Stained/Torn/Burn/Button Missing) and REQUIRES both a classification and an
 * attached photo (Req 9.4, 10.7).
 */

/** The four discrepancy classifications a Tagger/Packer may apply (Req 9.3). */
export const DISCREPANCY_KINDS = [
  'MISSING',
  'EXTRA',
  'UNKNOWN',
  'FOUND',
] as const;

/** The four defect classifications a Tagger/Packer may apply (Req 9.4). */
export const DEFECT_KINDS = ['STAINED', 'TORN', 'BURN', 'BUTTON_MISSING'] as const;

/** A recorded discrepancy on a lot item (Requirement 9.3). */
export const discrepancySchema = z.object({
  lotId: uuid,
  itemTypeId: uuid,
  bagId: uuid.nullish(),
  kind: DiscrepancyKind,
  quantity: z.number().int().min(0).max(999_999),
  note: z.string().max(500).optional(),
});
export type Discrepancy = z.infer<typeof discrepancySchema>;

/**
 * A flagged defect requiring a classification AND an attached photo
 * (Requirements 9.4, 10.7).
 */
export const defectSchema = z.object({
  lotId: uuid,
  itemTypeId: uuid,
  bagId: uuid.nullish(),
  kind: DefectKind,
  note: z.string().max(500).optional(),
  photoMediaId: uuid,
});
export type Defect = z.infer<typeof defectSchema>;

/** A minimally-shaped defect flag for completeness validation. */
export interface DefectFlagLike {
  kind?: unknown;
  photoMediaId?: unknown;
}

/**
 * The set of fields missing from a defect flag (Req 9.4, 10.8): a defect is
 * complete only when it carries BOTH a valid {@link DefectKind} classification
 * AND an attached photo (`photoMediaId`). Returns the names of any missing
 * fields (empty ⇒ complete) so the caller can reject with field-level detail
 * while retaining the entered values.
 *
 * Pure and shared so the Tagger/Packer UI and the server reject identically.
 */
export function missingDefectFields(flag: DefectFlagLike): string[] {
  const missing: string[] = [];
  const validKind =
    typeof flag.kind === 'string' &&
    (DEFECT_KINDS as readonly string[]).includes(flag.kind);
  if (!validKind) missing.push('kind');
  if (typeof flag.photoMediaId !== 'string' || flag.photoMediaId.length === 0) {
    missing.push('photoMediaId');
  }
  return missing;
}
