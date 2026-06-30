import { Module } from '@nestjs/common';
import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';

/**
 * Schedule calendar module (Req 5). Wires the schedules controller + the
 * {@link SchedulesService} (weekly master calendar, daily route view, holidays).
 *
 * Its data access depends only on globally-provided foundation services
 * ({@link PrismaModule}'s `ContextService`, plus the `@Global` `RbacModule` and
 * `TenancyModule`), so no extra imports are required.
 */
@Module({
  controllers: [SchedulesController],
  providers: [SchedulesService],
  exports: [SchedulesService],
})
export class SchedulesModule {}
