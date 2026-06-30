import { z } from 'zod';
import { LotStatus } from '../enums';
import { dayRouteSchema } from './schedule.schema';
import { uuid } from './common';

/**
 * Operational dashboard schemas (Requirement 17). Shared between the API
 * (response shaping) and the web app (TanStack Query response validation +
 * rendering) so the on-the-wire shape never drifts.
 *
 * Covers the KPI cards (17.1), the current-day schedule (17.2), the active
 * Admin_Alert strip (17.3), and the Laundry Pulse recent-activity ticker which
 * feeds the auto-refreshing live view (17.3, 17.4).
 */

/**
 * The six KPI cards displayed at the top of the dashboard (Req 17.1).
 *
 * `outstandingDuesPaise` is a PLACEHOLDER fixed at 0 in this build: billing /
 * invoicing is explicitly out of scope (Req 23), so there are no dues to total
 * yet. The field is kept on the contract so a future billing module can populate
 * it without a breaking change.
 */
export const dashboardKpisSchema = z.object({
  /** Count of non-deleted clients with `isActive = true`. */
  activeClients: z.number().int().min(0),
  /** Number of PICKUP entries on today's schedule (Asia/Kolkata). */
  todayPickups: z.number().int().min(0),
  /** Number of DELIVERY entries on today's schedule (Asia/Kolkata). */
  todayDeliveries: z.number().int().min(0),
  /** Lots whose status is not COMPLETED (and not soft-deleted). */
  ordersInProgress: z.number().int().min(0),
  /** Placeholder 0 — billing is out of scope this build (Req 23). */
  outstandingDuesPaise: z.number().int().min(0),
  /** Sum of MISSING pending-item quantities created in the current month. */
  missingItemsThisMonth: z.number().int().min(0),
});
export type DashboardKpis = z.infer<typeof dashboardKpisSchema>;

/**
 * A single active Admin_Alert summarised on the alert strip (Req 17.3). Derived
 * from lots currently blocked by an unacknowledged discrepancy (Req 12.3).
 */
export const dashboardAlertSchema = z.object({
  id: uuid,
  lotId: uuid,
  clientId: uuid,
  status: LotStatus,
  message: z.string(),
  /** UTC ISO-8601 instant the alert condition was last updated. */
  at: z.string(),
});
export type DashboardAlert = z.infer<typeof dashboardAlertSchema>;

/** The kind of operational event surfaced on the Laundry Pulse ticker. */
export const pulseActivityKind = z.enum(['LOT_STATUS', 'DISCREPANCY', 'COUNT']);
export type PulseActivityKind = z.infer<typeof pulseActivityKind>;

/**
 * A single recent-activity item on the Laundry Pulse live ticker (Req 17.3,
 * 17.4) — a recent lot status transition, discrepancy, or count entry.
 */
export const pulseActivitySchema = z.object({
  id: uuid,
  kind: pulseActivityKind,
  message: z.string(),
  /** UTC ISO-8601 instant the event occurred; the ticker renders newest first. */
  at: z.string(),
  lotId: uuid.nullable().optional(),
});
export type PulseActivity = z.infer<typeof pulseActivitySchema>;

/** `GET /dashboard` — KPI cards + today schedule + alert strip + pulse (Req 17). */
export const dashboardSchema = z.object({
  kpis: dashboardKpisSchema,
  todaySchedule: dayRouteSchema,
  alerts: z.array(dashboardAlertSchema),
  recentActivity: z.array(pulseActivitySchema),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

/** `GET /dashboard/pulse` — just the Laundry Pulse recent-activity feed (Req 17.3). */
export const dashboardPulseSchema = z.object({
  recentActivity: z.array(pulseActivitySchema),
});
export type DashboardPulse = z.infer<typeof dashboardPulseSchema>;
