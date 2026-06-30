import { z } from 'zod';
import { LotStatus } from '../enums';
import { uuid, versionToken } from './common';

/**
 * Lot lifecycle schemas (Requirements 12, 13). Stub skeleton for M0; the state
 * machine and history land in M4 (task 21.3).
 */

/** Query lots by status — powers Tagger/Packer queues (Req 9.1, 10.1). */
export const lotQuerySchema = z.object({
  status: LotStatus.optional(),
});
export type LotQuery = z.infer<typeof lotQuerySchema>;

/**
 * Lifecycle transition request (Requirement 13.*). A backward transition
 * (Admin-only) requires an override reason of 10..500 chars (Requirement 13.3).
 */
export const lotTransitionSchema = z
  .object({
    targetStatus: LotStatus,
    baseVersion: versionToken,
    overrideReason: z.string().min(10).max(500).optional(),
  })
  .strict();
export type LotTransition = z.infer<typeof lotTransitionSchema>;

/** Result of an accepted lot lifecycle transition (Req 13.1, 13.6). */
export const lotTransitionResultSchema = z.object({
  lotId: uuid,
  fromStatus: LotStatus,
  toStatus: LotStatus,
  version: versionToken,
});
export type LotTransitionResult = z.infer<typeof lotTransitionResultSchema>;

/** A lot summary row for the wash-pipeline Kanban board (Req 13.1). */
export const lotBoardCardSchema = z.object({
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  blocked: z.boolean(),
  version: versionToken,
  stage1At: z.string().datetime().nullable(),
});
export type LotBoardCard = z.infer<typeof lotBoardCardSchema>;

/** Acknowledge a discrepancy block on a lot (Requirement 12.5). */
export const ackDiscrepancySchema = z.object({
  lotId: uuid,
});
export type AckDiscrepancy = z.infer<typeof ackDiscrepancySchema>;

/** Result of an Admin discrepancy acknowledgement: the now-unblocked lot (Req 12.5). */
export const ackDiscrepancyResultSchema = z.object({
  lotId: uuid,
  blocked: z.boolean(),
  version: versionToken,
});
export type AckDiscrepancyResult = z.infer<typeof ackDiscrepancyResultSchema>;
