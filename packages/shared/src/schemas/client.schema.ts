import { z } from 'zod';
import { ClientType } from '../enums';
import { uuid } from './common';

/**
 * Client management schemas (Requirements 4, 6). Shared between the API (DTO
 * validation) and the web app (form resolvers) so validation never drifts.
 *
 * Covers the add-client wizard (4.1), roster search/filter (4.2), per-client
 * item-column configuration (4.3, 6.2), the exactly-two-weekday recurring
 * schedule (4.4), the Hotel fast-TAT flag (4.5), and the Client 360 view (4.7).
 */

/** Create a client via the add-client wizard (Requirement 4.1). */
export const createClientSchema = z.object({
  name: z.string().trim().min(1).max(200),
  clientType: ClientType,
  address: z.string().max(500).optional(),
  contactPhone: z.string().max(20).optional(),
  /** Hotel same/next-day turnaround flag (Requirement 4.5) — Hotel only. */
  fastTat: z.boolean().default(false),
});
export type CreateClient = z.infer<typeof createClientSchema>;

/** Roster search/filter query (Requirement 4.2). */
export const clientRosterQuerySchema = z.object({
  type: ClientType.optional(),
  active: z.coerce.boolean().optional(),
  q: z.string().max(200).optional(),
});
export type ClientRosterQuery = z.infer<typeof clientRosterQuerySchema>;

/** Configure per-client item columns (Requirement 4.3, 6.2). */
export const setItemColumnsSchema = z.object({
  itemTypeIds: z.array(uuid).min(1),
});
export type SetItemColumns = z.infer<typeof setItemColumnsSchema>;

/** Weekday index 0 (Sunday) through 6 (Saturday). */
export const weekday = z.number().int().min(0).max(6);

/**
 * Assign exactly two fixed weekdays as the recurring schedule (Requirement 4.4).
 * By convention the first weekday is the recurring PICKUP day and the second is
 * the recurring DELIVERY day; the service rejects anything other than exactly
 * two distinct weekdays.
 */
export const setScheduleSchema = z.object({
  weekdays: z
    .array(weekday)
    .length(2, 'Exactly two weekdays are required'),
});
export type SetSchedule = z.infer<typeof setScheduleSchema>;

/** Recurring schedule entry kind persisted on `ClientSchedule.kind`. */
export const ClientScheduleKind = z.enum(['PICKUP', 'DELIVERY']);
export type ClientScheduleKind = z.infer<typeof ClientScheduleKind>;

/** A client as returned by the roster and create endpoints (Requirement 4.1, 4.2). */
export const clientSchema = z.object({
  id: uuid,
  clientId: uuid,
  name: z.string(),
  clientType: ClientType,
  address: z.string().nullable().optional(),
  contactPhone: z.string().nullable().optional(),
  isActive: z.boolean(),
  fastTat: z.boolean(),
});
export type Client = z.infer<typeof clientSchema>;

/** A recurring schedule row in the Client 360 view (Requirement 4.7). */
export const client360ScheduleEntrySchema = z.object({
  weekday,
  kind: ClientScheduleKind,
});
export type Client360ScheduleEntry = z.infer<
  typeof client360ScheduleEntrySchema
>;

/** A configured item column in the Client 360 view (Requirement 4.7). */
export const client360ItemColumnSchema = z.object({
  itemTypeId: uuid,
  name: z.string(),
  position: z.number().int(),
});
export type Client360ItemColumn = z.infer<typeof client360ItemColumnSchema>;

/** A lot summary in the Client 360 view (Requirement 4.7). */
export const client360LotSchema = z.object({
  id: uuid,
  status: z.string(),
  createdAt: z.coerce.date(),
});
export type Client360Lot = z.infer<typeof client360LotSchema>;

/** A complaint summary in the Client 360 view (Requirement 4.7). */
export const client360ComplaintSchema = z.object({
  id: uuid,
  type: z.string(),
  status: z.string(),
  createdAt: z.coerce.date(),
});
export type Client360Complaint = z.infer<typeof client360ComplaintSchema>;

/** An outstanding (unresolved) issue in the Client 360 view (Requirement 4.7). */
export const client360IssueSchema = z.object({
  id: uuid,
  kind: z.string(),
  lotId: uuid,
  status: z.string(),
});
export type Client360Issue = z.infer<typeof client360IssueSchema>;

/**
 * The aggregated Client 360 view (Requirement 4.7): the client's profile,
 * recurring schedule, item configuration, lots, complaints, and outstanding
 * issues (open investigations + unresolved pending items).
 */
export const client360Schema = z.object({
  profile: clientSchema,
  schedule: z.array(client360ScheduleEntrySchema),
  itemColumns: z.array(client360ItemColumnSchema),
  lots: z.array(client360LotSchema),
  complaints: z.array(client360ComplaintSchema),
  outstandingIssues: z.array(client360IssueSchema),
});
export type Client360 = z.infer<typeof client360Schema>;
