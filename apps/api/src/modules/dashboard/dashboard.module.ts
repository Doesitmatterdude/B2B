import { Module } from '@nestjs/common';
import { SchedulesModule } from '../schedules/schedules.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

/**
 * Operational dashboard module (Req 17). Wires the dashboard controller +
 * {@link DashboardService} (KPI cards, current-day schedule, active Admin_Alert
 * strip, and the Laundry Pulse recent-activity feed).
 *
 * Its data-access dependencies (the global `ContextService`, `@Global`
 * `RbacModule`, and `TenancyModule`) are provided globally. It imports
 * {@link SchedulesModule} to reuse {@link SchedulesService} for the current-day
 * schedule (Req 17.2) rather than re-deriving the calendar.
 */
@Module({
  imports: [SchedulesModule],
  controllers: [DashboardController],
  providers: [DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
