import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import {
  createHolidaySchema,
  scheduleDayQuerySchema,
  scheduleWeekQuerySchema,
  type CreateHoliday,
  type DayRoute,
  type Holiday,
  type ScheduleDayQuery,
  type ScheduleWeekQuery,
  type WeekCalendar,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { SchedulesService } from './schedules.service';

/**
 * Schedule calendar controller (design API Design rows for `schedules`:
 * `GET /schedules/week`, `GET /schedules/day`, `POST /schedules/holidays`).
 * Thin by design — it validates input with the shared `@bls/shared` Zod schemas
 * via {@link ZodValidationPipe} and delegates all logic to
 * {@link SchedulesService}.
 *
 * `@Roles('ADMIN')` gates every route at the route-guard layer (Req 2.6); the
 * service re-checks the `SCHEDULE_MANAGE` capability and Postgres RLS enforces
 * the tenant scope.
 */
@Controller('schedules')
@Roles('ADMIN')
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  /** GET /schedules/week?date= — weekly master calendar (Req 5.1, 5.2). */
  @Get('week')
  week(
    @CurrentUser() principal: AuthPrincipal,
    @Query(new ZodValidationPipe(scheduleWeekQuerySchema)) query: ScheduleWeekQuery,
  ): Promise<WeekCalendar> {
    return this.schedules.week(principal, query);
  }

  /** GET /schedules/day?date= — daily route view (Req 5.3). */
  @Get('day')
  day(
    @CurrentUser() principal: AuthPrincipal,
    @Query(new ZodValidationPipe(scheduleDayQuerySchema)) query: ScheduleDayQuery,
  ): Promise<DayRoute> {
    return this.schedules.day(principal, query);
  }

  /** POST /schedules/holidays — mark a date as a holiday (Req 5.4). */
  @Post('holidays')
  @HttpCode(201)
  markHoliday(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(createHolidaySchema)) body: CreateHoliday,
  ): Promise<Holiday> {
    return this.schedules.markHoliday(principal, body);
  }
}
