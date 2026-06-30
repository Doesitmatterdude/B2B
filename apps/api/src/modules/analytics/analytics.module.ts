import { Module, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { ExportService } from './export.service';
import {
  ANALYTICS_TENANT_PROVIDER,
  RollupProcessor,
  type AnalyticsTenantProvider,
} from './rollup.processor';

/**
 * Analytics & reporting module (M6, Req 18).
 *
 *  - {@link AnalyticsController} serves `GET /reports/:type` and the CSV/PDF
 *    export endpoint.
 *  - {@link AnalyticsService} owns the incremental daily rollup (consumed by the
 *    repeatable BullMQ job) and the report builders.
 *  - {@link ExportService} renders reports to CSV/PDF.
 *  - {@link RollupProcessor} is the BullMQ worker for the repeatable
 *    `daily-rollup` job (scheduled by {@link JobScheduler} in the JobsModule).
 *
 * Data-access dependencies (`ContextService`, `RbacService`, `TenancyService`,
 * the `REDIS_CONNECTION`) are provided by global modules, so no imports are
 * needed here. The tenant provider resolves the seeded Operator Tenant from
 * config — the seam the rollup uses to iterate tenants like the outbox relay.
 */
const tenantProvider: Provider = {
  provide: ANALYTICS_TENANT_PROVIDER,
  inject: [ConfigService],
  useFactory:
    (config: ConfigService<AppConfig, true>): AnalyticsTenantProvider =>
    async () => [config.get('operatorTenantId', { infer: true })],
};

@Module({
  controllers: [AnalyticsController],
  providers: [AnalyticsService, ExportService, RollupProcessor, tenantProvider],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
