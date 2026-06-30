import { Module } from '@nestjs/common';
import { RateCardsController } from './rate-cards.controller';
import { RateCardsService } from './rate-cards.service';

/**
 * Rate card module (Req 23). Wires the rate-cards controller +
 * {@link RateCardsService} for per-client rate-card persistence.
 *
 * SCOPE NOTE: billing/invoicing is intentionally out of scope (Req 23.1); this
 * module stores rate-card pricing for future use only (Req 23.2).
 *
 * Its data-access dependencies (the global `ContextService`, the `@Global`
 * `RbacModule`, and `TenancyModule`) are provided globally, so no extra imports
 * are required. Exports {@link RateCardsService} for potential future reuse.
 */
@Module({
  controllers: [RateCardsController],
  providers: [RateCardsService],
  exports: [RateCardsService],
})
export class RateCardsModule {}
