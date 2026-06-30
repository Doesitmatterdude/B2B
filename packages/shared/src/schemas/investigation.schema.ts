import { z } from 'zod';
import { CountStage, InvestigationStatus } from '../enums';
import { uuid } from './common';

/**
 * Investigation schemas + transition rules (Requirement 14). Shared by the API
 * (DTO validation + the investigation state machine) and the web admin portal
 * (form resolvers + next-status options), so the legal-transition contract has a
 * single source of truth and the two never drift.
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

/**
 * The legal Investigation status transition graph (Requirement 14.4). A status
 * change is accepted if and only if `to` appears in the list keyed by the
 * current status; every other transition (including a no-op self transition and
 * any move out of the terminal CLOSED state) is rejected (Requirement 14.5).
 */
export const INVESTIGATION_TRANSITIONS: Readonly<
  Record<InvestigationStatusValue, readonly InvestigationStatusValue[]>
> = {
  OPEN: ['INVESTIGATING'],
  INVESTIGATING: ['RECOVERED', 'COMPENSATION'],
  RECOVERED: ['CLOSED'],
  COMPENSATION: ['CLOSED'],
  CLOSED: [],
};

/** A single Investigation status value (mirrors the {@link InvestigationStatus} enum). */
export type InvestigationStatusValue = z.infer<typeof InvestigationStatus>;

/**
 * Pure transition-legality predicate (Requirement 14.4, 14.5). True iff advancing
 * `from` → `to` is one of Open→Investigating, Investigating→Recovered,
 * Investigating→Compensation, Recovered→Closed, or Compensation→Closed.
 */
export function isLegalInvestigationTransition(
  from: InvestigationStatusValue,
  to: InvestigationStatusValue,
): boolean {
  return INVESTIGATION_TRANSITIONS[from]?.includes(to) ?? false;
}

/** The set of statuses an Investigation in `from` may legally transition to. */
export function nextInvestigationStatuses(
  from: InvestigationStatusValue,
): readonly InvestigationStatusValue[] {
  return INVESTIGATION_TRANSITIONS[from] ?? [];
}

/** A persisted Investigation case as returned to the Admin portal (Req 14.1). */
export const investigationSchema = z.object({
  id: uuid,
  lotId: uuid,
  clientId: uuid,
  itemTypeId: uuid,
  shortfallQty: z.number().int().min(1),
  originStage: CountStage,
  responsibleUserId: uuid.nullable(),
  status: InvestigationStatus,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Investigation = z.infer<typeof investigationSchema>;

/** A single appended Investigation status-change event (Req 14.3). */
export const investigationEventSchema = z.object({
  id: uuid,
  fromStatus: InvestigationStatus.nullable(),
  toStatus: InvestigationStatus,
  actingAdminId: uuid,
  note: z.string().max(1000).nullable(),
  createdAt: z.string().datetime(),
});
export type InvestigationEvent = z.infer<typeof investigationEventSchema>;

/** An Investigation with its ordered event log (the detail view — Req 14.3). */
export const investigationDetailSchema = investigationSchema.extend({
  events: z.array(investigationEventSchema),
});
export type InvestigationDetail = z.infer<typeof investigationDetailSchema>;
