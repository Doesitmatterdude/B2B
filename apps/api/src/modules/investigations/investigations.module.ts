import { Module } from '@nestjs/common';
import { InvestigationsController } from './investigations.controller';
import { InvestigationsService } from './investigations.service';

/**
 * Investigations module (Req 14). Wires the case-lifecycle controller + service
 * for the Admin-only investigation management API (manual create, list, detail,
 * and legal status transitions backed by {@link investigation.machine}).
 *
 * Its data-access dependencies (the global `ContextService` and `TenancyModule`)
 * are provided globally, so no extra imports are required. The same
 * `Investigation`/`InvestigationEvent` model is auto-populated by the
 * reconciliation service on a threshold shortfall (M3), so these endpoints
 * surface both manually- and auto-created cases. Exported so future analytics
 * modules can reuse the service.
 */
@Module({
  controllers: [InvestigationsController],
  providers: [InvestigationsService],
  exports: [InvestigationsService],
})
export class InvestigationsModule {}
