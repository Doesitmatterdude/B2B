import { Global, Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { OutboxRelayWorker } from './outbox-relay.worker';
import { OutboxService } from './outbox.service';

/**
 * Transactional outbox module (task 3.2).
 *
 * - {@link OutboxService} is exported so domain modules can write an Outbox row
 *   inside their own `runInContext` transaction (atomic with the domain change).
 * - {@link OutboxRelayWorker} drains PENDING rows into the BullMQ queue exposed
 *   by {@link JobsModule}'s `QUEUE_PORT`.
 *
 * Marked `@Global` so any domain module can inject {@link OutboxService} without
 * re-importing this module.
 */
@Global()
@Module({
  imports: [JobsModule],
  providers: [OutboxService, OutboxRelayWorker],
  exports: [OutboxService, OutboxRelayWorker],
})
export class OutboxModule {}
