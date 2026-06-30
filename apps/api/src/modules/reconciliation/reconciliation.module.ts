import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { ReconciliationService } from './reconciliation.service';

/**
 * Reconciliation module (Req 10.3-10.6). Provides the {@link ReconciliationService}
 * that computes the three-way net shortfall + stage-interval attribution and
 * auto-creates exactly one Investigation (with an Admin_Alert via the outbox)
 * when a lot's net shortfall exceeds the configured Shortfall_Threshold.
 *
 * It imports {@link SettingsModule} to resolve `SHORTFALL_THRESHOLD` (per-client
 * override -> tenant default -> fallback); its other dependencies (the global
 * `OutboxModule`) are provided globally. Exported so {@link CountsModule}'s
 * Stage 3 packing service can reuse it within the Stage 3 transaction.
 */
@Module({
  imports: [SettingsModule],
  providers: [ReconciliationService],
  exports: [ReconciliationService],
})
export class ReconciliationModule {}
