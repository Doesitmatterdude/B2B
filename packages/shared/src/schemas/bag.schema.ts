import { z } from 'zod';
import { BagStatus } from '../enums';
import { uuid } from './common';

/**
 * Bag management schemas (Requirement 7). Shared between the API (DTO
 * validation) and the web app (form resolvers) so validation never drifts.
 *
 * Covers assigning a bag to a Hostel/PG client (7.1, 7.2, 7.3), the global
 * tag-number uniqueness rule (7.4 — enforced server-side via the DB unique
 * constraint), activate/inactivate (7.7), and the per-bag / per-client / overall
 * Bag totals view (7.8).
 */

/** Create/assign a bag to a Hostel/PG client (Requirement 7.1, 7.3). */
export const createBagSchema = z.object({
  label: z.string().min(1).max(100),
  description: z.string().max(500).default(''),
  tagNumber: z.string().min(1).max(50),
  status: BagStatus.default('ACTIVE'),
});
export type CreateBag = z.infer<typeof createBagSchema>;

/** Activate/inactivate a bag (Requirement 7.7). */
export const updateBagStatusSchema = z.object({
  status: BagStatus,
});
export type UpdateBagStatus = z.infer<typeof updateBagStatusSchema>;

/** A bag as returned by the assign/status endpoints (Requirement 7.1, 7.3, 7.7). */
export const bagSchema = z.object({
  id: uuid,
  clientId: uuid,
  label: z.string(),
  description: z.string().nullable(),
  tagNumber: z.string(),
  status: BagStatus,
});
export type Bag = z.infer<typeof bagSchema>;

/**
 * The aggregated total recorded against a single Bag (Requirement 7.8). `total`
 * sums the per-item Stage 1 quantities recorded against the Bag identifier
 * (zero when no counts have been recorded yet — counts arrive in M2).
 */
export const bagTotalSchema = z.object({
  bagId: uuid,
  label: z.string(),
  tagNumber: z.string(),
  status: BagStatus,
  total: z.number().int().min(0),
});
export type BagTotal = z.infer<typeof bagTotalSchema>;

/**
 * Bag totals for a Client (Requirement 7.8): the per-bag totals for each Active
 * AND Inactive Bag, the per-client total across all Bags, and an overall
 * summary. The per-client total always equals the sum of the per-bag totals
 * (design Property 18).
 */
export const bagTotalsSchema = z.object({
  clientId: uuid,
  bags: z.array(bagTotalSchema),
  perClientTotal: z.number().int().min(0),
  summary: z.object({
    totalBags: z.number().int().min(0),
    activeBags: z.number().int().min(0),
    inactiveBags: z.number().int().min(0),
    grandTotal: z.number().int().min(0),
  }),
});
export type BagTotals = z.infer<typeof bagTotalsSchema>;
