import { z } from 'zod';
import { ClientType } from '../enums';
import { uuid } from './common';

/**
 * Client management schemas (Requirements 4, 6). Stub skeleton for M0; the full
 * wizard/roster/360 refinements land in M1 (tasks 8.x).
 */

/** Create a client via the add-client wizard (Requirement 4.1). */
export const createClientSchema = z.object({
  name: z.string().min(1).max(200),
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

/**
 * Assign exactly two fixed weekdays as the recurring schedule (Requirement 4.4).
 */
export const setScheduleSchema = z.object({
  weekdays: z
    .array(z.number().int().min(0).max(6))
    .length(2, 'Exactly two weekdays are required'),
});
export type SetSchedule = z.infer<typeof setScheduleSchema>;
