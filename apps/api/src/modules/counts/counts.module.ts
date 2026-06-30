import { Module } from '@nestjs/common';
import { CountsController } from './counts.controller';
import { CountEntriesService } from './count-entries.service';
import { Stage1PickupService } from './stage1-pickup.service';

/**
 * Counts module (Req 8-12). Wires the counts controller and the Stage 1 pickup
 * service plus the reusable {@link CountEntriesService} (normalized CountEntry
 * write + LotItem roll-up — Req 12.6), which later stages (M3/M4) reuse.
 *
 * Its data-access dependencies (the global `ContextService`, `@Global`
 * `RbacModule`, and `TenancyModule`) are provided globally, so no extra imports
 * are required. Exports {@link CountEntriesService} so the Stage 2/3/4 services
 * can reuse the same `recordStage(...)` primitive.
 */
@Module({
  controllers: [CountsController],
  providers: [Stage1PickupService, CountEntriesService],
  exports: [CountEntriesService, Stage1PickupService],
})
export class CountsModule {}
