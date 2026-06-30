import { Module } from '@nestjs/common';
import { LotsController } from './lots.controller';
import { LotsService } from './lots.service';

/**
 * Lots module (Req 12, 13). Wires the lot-lifecycle controller + service for the
 * wash-pipeline transitions and status board (task 18.2). The focused
 * forward-by-one {@link LotsService} is extended by task 21.3 (Admin backward
 * override + DELIVERED-with-pending gating).
 *
 * Its data-access dependencies (the global `ContextService` and `TenancyModule`)
 * are provided globally, so no extra imports are required. Exports
 * {@link LotsService} so later modules can reuse the transition primitive.
 */
@Module({
  controllers: [LotsController],
  providers: [LotsService],
  exports: [LotsService],
})
export class LotsModule {}
