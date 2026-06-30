import { Injectable } from '@nestjs/common';
import {
  dashboardPulseSchema,
  dashboardSchema,
  type Dashboard,
  type DashboardPulse,
} from '@bls/shared';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { SchedulesService } from '../schedules/schedules.service';
import { TenancyService } from '../tenancy/tenancy.service';
import {
  buildAlerts,
  buildRecentActivity,
  computeDashboardKpis,
  kolkataMonthRangeUtc,
  PULSE_LIMIT,
  type CountActivityLike,
  type DiscrepancyActivityLike,
  type LotStatusHistoryLike,
} from './dashboard.calc';

/** How many of each event type to pull before merging into the pulse feed. */
const PULSE_FETCH = 15;

/**
 * Operational dashboard service (Requirement 17). Assembles the at-a-glance
 * Admin view: the six KPI cards (17.1), the current-day schedule (17.2), the
 * active Admin_Alert strip (17.3), and the Laundry Pulse recent-activity feed
 * (17.3, 17.4).
 *
 * Layering follows the established module conventions (controllers thin,
 * services hold logic, data access wrapped in `ContextService.runInContext`):
 *  - the route guard gates `@Roles('ADMIN')` (Req 2.6),
 *  - this service re-checks the `ANALYTICS_VIEW` capability via {@link RbacService},
 *  - Postgres RLS scopes every read to the request's Operator Tenant (the Admin
 *    policy is tenant-only, so KPIs aggregate across all clients — design RLS).
 *
 * All KPI / alert / pulse arithmetic lives in the pure helpers in
 * `dashboard.calc.ts`; this service only fetches the raw rows and shapes the
 * response, keeping the math unit-testable without a database (task 24.3). The
 * current-day schedule is produced by reusing {@link SchedulesService} rather
 * than re-deriving the calendar (Req 17.2).
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
    private readonly schedules: SchedulesService,
  ) {}

  /** Build the full dashboard payload (Req 17.1-17.4). */
  async getDashboard(
    principal: AuthPrincipal | undefined,
    now: Date = new Date(),
  ): Promise<Dashboard> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'ANALYTICS_VIEW');

    // Current-day schedule (Asia/Kolkata civil date), reusing SchedulesService.
    const todaySchedule = await this.schedules.day(principal, {
      date: kolkataTodayIso(now),
    });

    const { startUtc, endUtc } = kolkataMonthRangeUtc(now);

    const payload = await this.context.runInContext(ctx, async (tx) => {
      const [clients, lots, pendingItems, blockedLots, history, discrepancies, counts] =
        await Promise.all([
          tx.client.findMany({ select: { isActive: true } }),
          // Orders In Progress: lots not yet COMPLETED (soft-deleted excluded by
          // the global read middleware; the calc re-checks defensively).
          tx.lot.findMany({
            where: { status: { not: 'COMPLETED' } },
            select: { status: true },
          }),
          // Missing Items This Month: MISSING pending items created this month.
          tx.pendingItem.findMany({
            where: { kind: 'MISSING', createdAt: { gte: startUtc, lt: endUtc } },
            select: { kind: true, quantity: true, createdAt: true },
          }),
          // Active Admin_Alerts: lots held by an unacknowledged discrepancy.
          tx.lot.findMany({
            where: { blocked: true },
            orderBy: { updatedAt: 'desc' },
            select: { id: true, clientId: true, status: true, updatedAt: true },
          }),
          tx.lotStatusHistory.findMany({
            orderBy: { createdAt: 'desc' },
            take: PULSE_FETCH,
            select: { id: true, lotId: true, toStatus: true, createdAt: true },
          }),
          tx.discrepancy.findMany({
            orderBy: { createdAt: 'desc' },
            take: PULSE_FETCH,
            select: {
              id: true,
              lotId: true,
              kind: true,
              quantity: true,
              createdAt: true,
            },
          }),
          tx.countEntry.findMany({
            orderBy: { recordedAt: 'desc' },
            take: PULSE_FETCH,
            select: {
              id: true,
              lotItemId: true,
              stage: true,
              quantity: true,
              recordedAt: true,
            },
          }),
        ]);

      const kpis = computeDashboardKpis({
        clients,
        scheduleEntries: todaySchedule.entries,
        lots,
        pendingItems,
        monthStartUtc: startUtc,
        monthEndUtc: endUtc,
      });

      return {
        kpis,
        todaySchedule,
        alerts: buildAlerts(blockedLots),
        recentActivity: buildRecentActivity(
          history as LotStatusHistoryLike[],
          discrepancies as DiscrepancyActivityLike[],
          counts as CountActivityLike[],
          PULSE_LIMIT,
        ),
      };
    });

    return dashboardSchema.parse(payload);
  }

  /**
   * Build only the Laundry Pulse recent-activity feed (Req 17.3, 17.4), backing
   * the lightweight `GET /dashboard/pulse` polling endpoint used by the live
   * ticker between full dashboard refreshes.
   */
  async getPulse(
    principal: AuthPrincipal | undefined,
  ): Promise<DashboardPulse> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'ANALYTICS_VIEW');

    const payload = await this.context.runInContext(ctx, async (tx) => {
      const [history, discrepancies, counts] = await Promise.all([
        tx.lotStatusHistory.findMany({
          orderBy: { createdAt: 'desc' },
          take: PULSE_FETCH,
          select: { id: true, lotId: true, toStatus: true, createdAt: true },
        }),
        tx.discrepancy.findMany({
          orderBy: { createdAt: 'desc' },
          take: PULSE_FETCH,
          select: {
            id: true,
            lotId: true,
            kind: true,
            quantity: true,
            createdAt: true,
          },
        }),
        tx.countEntry.findMany({
          orderBy: { recordedAt: 'desc' },
          take: PULSE_FETCH,
          select: {
            id: true,
            lotItemId: true,
            stage: true,
            quantity: true,
            recordedAt: true,
          },
        }),
      ]);

      return {
        recentActivity: buildRecentActivity(
          history as LotStatusHistoryLike[],
          discrepancies as DiscrepancyActivityLike[],
          counts as CountActivityLike[],
          PULSE_LIMIT,
        ),
      };
    });

    return dashboardPulseSchema.parse(payload);
  }
}

/**
 * Today's civil date (`YYYY-MM-DD`) in Asia/Kolkata for the supplied instant.
 * The dashboard's "today" tracks the business timezone (Req 24), so a request
 * just after UTC-midnight still resolves to the correct local day.
 */
function kolkataTodayIso(now: Date): string {
  // en-CA renders ISO-style YYYY-MM-DD; the timeZone option does the conversion.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
