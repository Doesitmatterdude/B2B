import { Module } from '@nestjs/common';
import { ReconciliationModule } from '../reconciliation/reconciliation.module';
import { CountsController } from './counts.controller';
import { CountEntriesService } from './count-entries.service';
import { PackingSlipService } from './packing-slip.service';
import { Stage1PickupService } from './stage1-pickup.service';
import { Stage2TaggingService } from './stage2-tagging.service';
import { Stage3PackingService } from './stage3-packing.service';
import { Stage4DeliveryService } from './stage4-delivery.service';

/**
 * Counts module (Req 8-12). Wires the counts controller and the stage services
 * (Stage 1 pickup, Stage 2 tagging, Stage 3 packing) plus the reusable
 * {@link CountEntriesService} (normalized CountEntry write + LotItem roll-up —
 * Req 12.6) and the {@link PackingSlipService} (Req 10A).
 *
 * It imports {@link ReconciliationModule} so the Stage 3 service can compute the
 * three-way reconciliation + auto-create the threshold-triggered Investigation
 * (Req 10.3-10.6). Its other data-access dependencies (the global
 * `ContextService`, `@Global` `RbacModule`, `TenancyModule`, `OutboxModule`, and
 * `EventsModule`) are provided globally, so no extra imports are required.
 * Exports {@link CountEntriesService} so the Stage 4 service (M4) reuses the same
 * `recordStage(...)` primitive.
 */
@Module({
  imports: [ReconciliationModule],
  controllers: [CountsController],
  providers: [
    Stage1PickupService,
    Stage2TaggingService,
    Stage3PackingService,
    Stage4DeliveryService,
    PackingSlipService,
    CountEntriesService,
  ],
  exports: [
    CountEntriesService,
    Stage1PickupService,
    Stage2TaggingService,
    Stage3PackingService,
    Stage4DeliveryService,
    PackingSlipService,
  ],
})
export class CountsModule {}
