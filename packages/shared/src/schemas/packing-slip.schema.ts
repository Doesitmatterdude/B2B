import { z } from 'zod';
import { uuid } from './common';

/**
 * Packing-slip schema (Requirement 10A). Stub skeleton for M0; the
 * generate/parse round-trip implementation lands in M3 (task 19.3).
 *
 * Round-trip guarantee (Property 3): parsing a generated slip back into this
 * structured shape yields per-item quantities exactly equal to the Stage 3 counts
 * used to generate it, including every lot item.
 */

/** A single line on a packing slip (one lot item + its Stage 3 quantity). */
export const packingSlipLineSchema = z.object({
  itemTypeId: uuid,
  itemTypeName: z.string().min(1),
  bagId: uuid.nullish(),
  stage3Quantity: z.number().int().min(0).max(999_999),
});
export type PackingSlipLine = z.infer<typeof packingSlipLineSchema>;

/** Structured representation of a generated packing slip. */
export const packingSlipSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  generatedAt: z.string().datetime(), // UTC ISO-8601
  lines: z.array(packingSlipLineSchema).min(1),
  totalQuantity: z.number().int().min(0),
});
export type PackingSlip = z.infer<typeof packingSlipSchema>;
