import { z } from 'zod';
import { DiscrepancyKind, DefectKind } from '../enums';
import { uuid } from './common';

/**
 * Discrepancy & defect schemas (Requirements 9, 10, 12). Stub skeleton for M0;
 * full validation lands with the Tagger/Packer modules (tasks 18.x, 19.x).
 */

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
