import { Module } from '@nestjs/common';
import { CountsModule } from '../counts/counts.module';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';

/**
 * Sync module (Req 16). Wires the `POST /sync` offline-batch endpoint and its
 * service. It imports {@link CountsModule} to reuse the exported
 * {@link Stage1PickupService} so an offline Stage 1 pickup synchronizes through
 * exactly the same validated, idempotent path as an online submission.
 *
 * Its remaining dependencies — the global `ContextService`, `@Global`
 * `RbacModule`, and `TenancyModule` — are provided globally, so no extra imports
 * are required.
 */
@Module({
  imports: [CountsModule],
  controllers: [SyncController],
  providers: [SyncService],
  exports: [SyncService],
})
export class SyncModule {}
