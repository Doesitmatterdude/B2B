import { z } from 'zod';
import { BagStatus } from '../enums';

/**
 * Bag management schemas (Requirement 7). Stub skeleton for M0; uniqueness and
 * Hostel/PG eligibility are enforced server-side in M1 (task 10.x).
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
