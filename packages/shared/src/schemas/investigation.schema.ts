import { z } from 'zod';
import { CountStage, InvestigationStatus } from '../enums';
import { uuid } from './common';

/**
 * Investigation schemas (Requirement 14). Stub skeleton for M0; transition
 * legality is enforced by the investigation state machine in M4 (task 22.1).
 */

/** Create an investigation case (Requirement 14.1). */
export const createInvestigationSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  itemTypeId: uuid,
  shortfallQty: z.number().int().min(1), // >= 1 (Requirement 14.1)
  originStage: CountStage,
  responsibleUserId: uuid.nullish(),
});
export type CreateInvestigation = z.infer<typeof createInvestigationSchema>;

/** Change an investigation status with an optional note (Requirement 14.3). */
export const investigationStatusChangeSchema = z.object({
  toStatus: InvestigationStatus,
  note: z.string().max(1000).optional(),
});
export type InvestigationStatusChange = z.infer<
  typeof investigationStatusChangeSchema
>;
