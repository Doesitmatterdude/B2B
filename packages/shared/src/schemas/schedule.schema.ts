import { z } from 'zod';
import { ClientType } from '../enums';
import { ClientScheduleKind, weekday } from './client.schema';
import { uuid } from './common';

/**
 * Schedule calendar schemas (Requirement 5). Shared between the API (DTO
 * validation + response shaping) and the web app (form resolvers + calendar
 * rendering) so validation and the on-the-wire shape never drift.
 *
 * Covers the weekly master calendar (5.1, 5.2), the daily route view (5.3), and
 * marking a date as a holiday excluded from generation for all clients (5.4).
 */

/** A calendar date in `YYYY-MM-DD` form (timezone-neutral civil date). */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format');
export type IsoDate = z.infer<typeof isoDate>;

/** `GET /schedules/week?date=` — the anchor date whose week is returned (5.1). */
export const scheduleWeekQuerySchema = z.object({ date: isoDate });
export type ScheduleWeekQuery = z.infer<typeof scheduleWeekQuerySchema>;

/** `GET /schedules/day?date=` — the date whose route view is returned (5.3). */
export const scheduleDayQuerySchema = z.object({ date: isoDate });
export type ScheduleDayQuery = z.infer<typeof scheduleDayQuerySchema>;

/** `POST /schedules/holidays` — mark a date as a holiday (5.4). */
export const createHolidaySchema = z.object({
  date: isoDate,
  reason: z.string().max(500).optional(),
});
export type CreateHoliday = z.infer<typeof createHolidaySchema>;

/**
 * A single scheduled pickup/delivery entry on the calendar (5.1, 5.2, 5.3).
 * `color` is derived from `clientType` via the shared `colorForClientType`
 * mapping so the API and web app render identical colors.
 */
export const scheduleEntrySchema = z.object({
  date: isoDate,
  weekday,
  clientId: uuid,
  clientName: z.string(),
  clientType: ClientType,
  kind: ClientScheduleKind,
  color: z.string(),
});
export type ScheduleEntry = z.infer<typeof scheduleEntrySchema>;

/** The weekly master calendar for all active clients (5.1, 5.2). */
export const weekCalendarSchema = z.object({
  weekStart: isoDate,
  weekEnd: isoDate,
  /** Holiday dates within the week, excluded from generation (5.4). */
  holidays: z.array(isoDate),
  entries: z.array(scheduleEntrySchema),
});
export type WeekCalendar = z.infer<typeof weekCalendarSchema>;

/** The daily route view listing clients scheduled for a date (5.3, 5.4). */
export const dayRouteSchema = z.object({
  date: isoDate,
  weekday,
  isHoliday: z.boolean(),
  entries: z.array(scheduleEntrySchema),
});
export type DayRoute = z.infer<typeof dayRouteSchema>;

/** A persisted holiday as returned by `POST /schedules/holidays` (5.4). */
export const holidaySchema = z.object({
  id: uuid,
  date: isoDate,
  reason: z.string().nullable().optional(),
});
export type Holiday = z.infer<typeof holidaySchema>;
