import { Module } from '@nestjs/common';
import { BagsController } from './bags.controller';
import { BagsService } from './bags.service';

/**
 * Bag management module (Req 7). Wires the bags controller + {@link BagsService}
 * (assign bags to Hostel/PG clients, global tag-number uniqueness, activate/
 * inactivate, and per-bag / per-client / overall totals).
 *
 * Its data-access dependencies (the global `ContextService`, the `@Global`
 * `RbacModule`, and `TenancyModule`) are provided globally, so no extra imports
 * are required. Exports {@link BagsService} so downstream count modules (M2/M3)
 * can reuse bag eligibility/total logic.
 */
@Module({
  controllers: [BagsController],
  providers: [BagsService],
  exports: [BagsService],
})
export class BagsModule {}
