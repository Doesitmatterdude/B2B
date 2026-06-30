import { Injectable } from '@nestjs/common';
import {
  ClientScheduleKind,
  colorForClientType,
  createHolidaySchema,
  dayRouteSchema,
  holidaySchema,
  scheduleDayQuerySchema,
  scheduleWeekQuerySchema,
  weekCalendarSchema,
  type CreateHoliday,
  type DayRoute,
  type Holiday,
  type ScheduleDayQuery,
  type ScheduleEntry,
  type ScheduleWeekQuery,
  type WeekCalendar,
} from '@bls/shared';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';

/** Number of days in a calendar week (Sunday..Saturday). */
const DAYS_IN_WEEK = 7;

/**
 * The slice of a client + its recurring schedule the calendar builder reads.
 * Mirrors the `select` used in {@link SchedulesService.loadActiveClients}.
 */
interface ClientWithSchedule {
  id: string;
  name: string;
  clientType: ScheduleEntry['clientType'];
  schedules: { weekday: number; kind: string }[];
}

/**
 * Schedule calendar service (Requirement 5). Holds all calendar logic — the
 * controller is a thin HTTP adapter (module conventions: controllers thin,
 * services hold logic, data access wrapped in `ContextService.runInContext`).
 *
 * Enforcement layering (design "Request Lifecycle and Layering"):
 *  - the route guard gates `@Roles('ADMIN')` on every endpoint (Req 2.6),
 *  - this service re-checks the `SCHEDULE_MANAGE` capability via {@link RbacService}
 *    at the service layer (Req 2.1, 2.6),
 *  - Postgres RLS scopes `Client`/`ClientSchedule`/`Holiday` rows to the request's
 *    Operator Tenant (Admin policy is tenant-only — design RLS).
 *
 * The weekly master calendar is GENERATED from each active client's two
 * `ClientSchedule` weekdays (Req 4.4): a PICKUP entry on its pickup weekday and a
 * DELIVERY entry on its delivery weekday, color-coded by Client_Type (Req 5.2).
 * Dates marked as holidays are excluded from generation for ALL clients (Req 5.4).
 *
 * Civil dates are handled in `YYYY-MM-DD` form via UTC-midnight arithmetic so the
 * mapping from a schedule weekday to a concrete date is timezone-neutral and
 * stable regardless of server locale.
 */
@Injectable()
export class SchedulesService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
  ) {}

  /**
   * Build the weekly master calendar for all active clients (Req 5.1, 5.2). The
   * week is the Sunday-anchored week containing the supplied `date`. Each active
   * client contributes one entry per recurring schedule row, placed on the
   * week's date matching that row's weekday and color-coded by Client_Type.
   * Entries that would fall on a holiday are omitted (Req 5.4).
   */
  async week(
    principal: AuthPrincipal | undefined,
    query: ScheduleWeekQuery,
  ): Promise<WeekCalendar> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'SCHEDULE_MANAGE');

    const { date } = scheduleWeekQuerySchema.parse(query);
    const weekStart = startOfWeekIso(date);
    const weekDates = Array.from({ length: DAYS_IN_WEEK }, (_, i) =>
      addDaysIso(weekStart, i),
    );
    const weekEnd = weekDates[DAYS_IN_WEEK - 1];

    return this.context.runInContext(ctx, async (tx) => {
      const holidayRows = await tx.holiday.findMany({
        where: {
          date: { gte: parseIsoDateUtc(weekStart), lte: parseIsoDateUtc(weekEnd) },
        },
        select: { date: true },
      });
      const holidaySet = new Set(holidayRows.map((h) => isoFromDate(h.date)));

      const clients = await this.loadActiveClients(tx);
      const entries: ScheduleEntry[] = [];
      for (const client of clients) {
        for (const schedule of client.schedules) {
          const entryDate = weekDates[schedule.weekday];
          // Holidays are excluded from generation for ALL clients (Req 5.4).
          if (holidaySet.has(entryDate)) continue;
          entries.push(this.toEntry(client, entryDate, schedule));
        }
      }

      return weekCalendarSchema.parse({
        weekStart,
        weekEnd,
        holidays: [...holidaySet].sort(),
        entries,
      });
    });
  }

  /**
   * Build the daily route view (Req 5.3): the list of clients scheduled for the
   * supplied `date`. When the date is a holiday the route is empty and flagged,
   * since holidays are excluded from generation for all clients (Req 5.4).
   */
  async day(
    principal: AuthPrincipal | undefined,
    query: ScheduleDayQuery,
  ): Promise<DayRoute> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'SCHEDULE_MANAGE');

    const { date } = scheduleDayQuerySchema.parse(query);
    const weekday = weekdayOfIso(date);

    return this.context.runInContext(ctx, async (tx) => {
      const holiday = await tx.holiday.findFirst({
        where: { date: parseIsoDateUtc(date) },
        select: { id: true },
      });
      if (holiday) {
        return dayRouteSchema.parse({ date, weekday, isHoliday: true, entries: [] });
      }

      const clients = await this.loadActiveClients(tx);
      const entries: ScheduleEntry[] = [];
      for (const client of clients) {
        for (const schedule of client.schedules) {
          if (schedule.weekday !== weekday) continue;
          entries.push(this.toEntry(client, date, schedule));
        }
      }

      return dayRouteSchema.parse({ date, weekday, isHoliday: false, entries });
    });
  }

  /**
   * Mark a date as a holiday (Req 5.4): once recorded, the date is excluded from
   * schedule generation for all clients. Idempotent per (tenant, date): a repeat
   * call updates the reason and revives a previously soft-deleted holiday.
   */
  async markHoliday(
    principal: AuthPrincipal | undefined,
    input: CreateHoliday,
  ): Promise<Holiday> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'SCHEDULE_MANAGE');

    const data = createHolidaySchema.parse(input);
    const date = parseIsoDateUtc(data.date);

    return this.context.runInContext(ctx, async (tx) => {
      const row = await tx.holiday.upsert({
        where: { tenantId_date: { tenantId: ctx.tenantId, date } },
        update: { reason: data.reason ?? null, deletedAt: null },
        create: { tenantId: ctx.tenantId, date, reason: data.reason ?? null },
        select: { id: true, date: true, reason: true },
      });
      return holidaySchema.parse({
        id: row.id,
        date: isoFromDate(row.date),
        reason: row.reason,
      });
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /**
   * Load active clients with their (non-deleted) recurring schedule rows. The
   * nested `where: { deletedAt: null }` is explicit because the global
   * soft-delete read middleware only filters the top-level query.
   */
  private loadActiveClients(
    tx: Parameters<Parameters<ContextService['runInContext']>[1]>[0],
  ): Promise<ClientWithSchedule[]> {
    return tx.client.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        clientType: true,
        schedules: {
          where: { deletedAt: null },
          select: { weekday: true, kind: true },
        },
      },
      orderBy: { name: 'asc' },
    }) as unknown as Promise<ClientWithSchedule[]>;
  }

  /** Build one calendar entry, color-coded by Client_Type (Req 5.2). */
  private toEntry(
    client: ClientWithSchedule,
    date: string,
    schedule: { weekday: number; kind: string },
  ): ScheduleEntry {
    return {
      date,
      weekday: schedule.weekday,
      clientId: client.id,
      clientName: client.name,
      clientType: client.clientType,
      kind: ClientScheduleKind.parse(schedule.kind),
      color: colorForClientType(client.clientType),
    };
  }
}

// ── Pure civil-date helpers (UTC-midnight, timezone-neutral) ──────────────────

/** Parse a `YYYY-MM-DD` civil date as a UTC-midnight `Date`. */
function parseIsoDateUtc(s: string): Date {
  return new Date(`${s}T00:00:00.000Z`);
}

/** Render a `Date` as its `YYYY-MM-DD` civil date (UTC). */
function isoFromDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Weekday index (0 = Sunday .. 6 = Saturday) of a `YYYY-MM-DD` civil date. */
function weekdayOfIso(s: string): number {
  return parseIsoDateUtc(s).getUTCDay();
}

/** The Sunday-anchored start of the week containing `s` (as `YYYY-MM-DD`). */
function startOfWeekIso(s: string): string {
  const d = parseIsoDateUtc(s);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return isoFromDate(d);
}

/** Add `n` days to a `YYYY-MM-DD` civil date, returning `YYYY-MM-DD`. */
function addDaysIso(s: string, n: number): string {
  const d = parseIsoDateUtc(s);
  d.setUTCDate(d.getUTCDate() + n);
  return isoFromDate(d);
}
