import { Controller, Get } from '@nestjs/common';
import type { Dashboard, DashboardPulse } from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { DashboardService } from './dashboard.service';

/**
 * Operational dashboard controller (design API row `dashboard` —
 * `GET /dashboard`; Req 17). Thin by design: it delegates all assembly and
 * arithmetic to {@link DashboardService}.
 *
 * `@Roles('ADMIN')` gates every route at the route-guard layer (Req 2.6); the
 * service re-checks the `ANALYTICS_VIEW` capability and Postgres RLS scopes the
 * reads to the request's Operator Tenant.
 */
@Controller('dashboard')
@Roles('ADMIN')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  /** GET /dashboard — KPI cards + today schedule + alert strip + pulse (Req 17). */
  @Get()
  get(@CurrentUser() principal: AuthPrincipal): Promise<Dashboard> {
    return this.dashboard.getDashboard(principal);
  }

  /** GET /dashboard/pulse — Laundry Pulse recent-activity feed only (Req 17.3, 17.4). */
  @Get('pulse')
  pulse(@CurrentUser() principal: AuthPrincipal): Promise<DashboardPulse> {
    return this.dashboard.getPulse(principal);
  }
}
