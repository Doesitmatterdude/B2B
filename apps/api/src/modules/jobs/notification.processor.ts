import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import IORedis from 'ioredis';
import {
  NotificationsService,
  type AlertPayload,
} from '../notifications/notifications.service';
import { QUEUE_NAMES, REDIS_CONNECTION, asConnection } from './queue.config';

/** The job payload the outbox relay enqueues for each PENDING alert row. */
interface NotificationJobData {
  outboxId?: string;
  tenantId: string;
  type: string;
  payload?: AlertPayload;
}

/**
 * Notification queue processor (design "Reliable Asynchronous Processing" +
 * "Notifications"). Consumes the jobs the outbox relay enqueues for raised
 * Admin_Alerts and delivers them through the {@link NotificationsService}:
 * recipients are resolved to Admin/Worker users only (never a Client — Req 19.1,
 * 19.2) and delivered WhatsApp-first with SMS fallback plus web push where
 * subscribed (Req 19.3, 19.4).
 *
 * BullMQ stores job state in Redis, so a job interrupted by a process restart is
 * re-delivered to a worker after restart rather than being lost (Req 25.3). When
 * {@link NotificationsService.processAlert} throws (a transient transport error),
 * BullMQ retries per the job's `attempts`/`backoff` (Req 25.2).
 */
@Injectable()
export class NotificationProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationProcessor.name);
  private worker?: Worker;

  constructor(
    @Inject(REDIS_CONNECTION) private readonly connection: IORedis,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker(
      QUEUE_NAMES.NOTIFICATIONS,
      async (job: Job) => this.handle(job),
      { connection: asConnection(this.connection), concurrency: 5 },
    );

    this.worker.on('failed', (job, err) => {
      this.logger.warn(
        `notification job ${job?.id ?? '?'} failed (attempt ${
          job?.attemptsMade ?? 0
        }): ${err.message}`,
      );
    });
  }

  /**
   * Deliver one alert to its resolved Admin/Worker recipients. Returning
   * normally marks the job DONE; throwing triggers BullMQ's durable
   * retry/backoff (Req 25.2).
   */
  private async handle(job: Job): Promise<void> {
    const data = job.data as NotificationJobData;
    if (!data?.tenantId || !data?.type) {
      this.logger.warn(
        `notification job ${job.id} missing tenantId/type; skipping`,
      );
      return;
    }

    const delivered = await this.notifications.processAlert({
      tenantId: data.tenantId,
      type: data.type,
      payload: data.payload ?? {},
    });
    this.logger.debug(
      `notification job ${job.id} type=${data.type} delivered to ${delivered} recipient(s)`,
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
