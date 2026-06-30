import { Global, Module, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue, type JobsOptions } from 'bullmq';
import IORedis from 'ioredis';
import type { AppConfig } from '../../config/configuration';
import { NotificationsModule } from '../notifications/notifications.module';
import { NotificationProcessor } from './notification.processor';
import { JobScheduler } from './scheduler';
import {
  DEFAULT_JOB_OPTIONS,
  NOTIFICATION_QUEUE,
  QUEUE_NAMES,
  QUEUE_PORT,
  REDIS_CONNECTION,
  asConnection,
  createRedisConnection,
  type QueuePort,
} from './queue.config';

/**
 * BullMQ-backed {@link QueuePort}. Enqueues jobs onto the notifications queue
 * with the durable {@link DEFAULT_JOB_OPTIONS} (retry + exponential backoff).
 */
class BullQueuePort implements QueuePort {
  constructor(private readonly queue: Queue) {}

  async add(jobName: string, data: unknown, opts?: JobsOptions): Promise<void> {
    await this.queue.add(jobName, data, { ...DEFAULT_JOB_OPTIONS, ...opts });
  }
}

const redisProvider: Provider = {
  provide: REDIS_CONNECTION,
  inject: [ConfigService],
  useFactory: (config: ConfigService<AppConfig, true>): IORedis =>
    createRedisConnection(config.get('redis', { infer: true }).url),
};

const notificationQueueProvider: Provider = {
  provide: NOTIFICATION_QUEUE,
  inject: [REDIS_CONNECTION],
  useFactory: (connection: IORedis): Queue =>
    new Queue(QUEUE_NAMES.NOTIFICATIONS, {
      connection: asConnection(connection),
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    }),
};

const queuePortProvider: Provider = {
  provide: QUEUE_PORT,
  inject: [NOTIFICATION_QUEUE],
  useFactory: (queue: Queue): QueuePort => new BullQueuePort(queue),
};

/**
 * Jobs module (task 3.1): owns the shared Redis connection, the notifications
 * BullMQ queue + worker, and the repeatable-job scheduler. Exports the
 * {@link QUEUE_PORT} so the transactional-outbox relay (task 3.2) can enqueue
 * durable jobs without depending on BullMQ directly.
 *
 * Marked `@Global` so domain modules can enqueue work without re-importing.
 */
@Global()
@Module({
  imports: [NotificationsModule],
  providers: [
    redisProvider,
    notificationQueueProvider,
    queuePortProvider,
    NotificationProcessor,
    JobScheduler,
  ],
  exports: [REDIS_CONNECTION, NOTIFICATION_QUEUE, QUEUE_PORT],
})
export class JobsModule {}
