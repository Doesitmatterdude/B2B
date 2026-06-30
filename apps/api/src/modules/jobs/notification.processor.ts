import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import IORedis from 'ioredis';
import { QUEUE_NAMES, REDIS_CONNECTION, asConnection } from './queue.config';

/**
 * Notification queue processor (design "Reliable Asynchronous Processing" >
 * BullMQ job queue). This is the STUB introduced in task 3.1 — it consumes jobs
 * the outbox relay enqueues and acknowledges them. The real WhatsApp -> SMS ->
 * web push delivery chain is wired in task 29.1; this stub establishes the
 * durable worker so jobs are processed (and survive restart) from the start.
 *
 * BullMQ stores job state in Redis, so a job interrupted by a process restart is
 * re-delivered to a worker after restart rather than being lost (Req 25.3). On a
 * thrown error BullMQ retries per the job's `attempts`/`backoff` (Req 25.2).
 */
@Injectable()
export class NotificationProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationProcessor.name);
  private worker?: Worker;

  constructor(
    @Inject(REDIS_CONNECTION) private readonly connection: IORedis,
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
   * Stub handler: log and acknowledge. Returning normally marks the job DONE;
   * throwing would trigger BullMQ's durable retry/backoff. Real channel delivery
   * is implemented in task 29.1 (notifications module).
   */
  private async handle(job: Job): Promise<void> {
    this.logger.debug(
      `processing notification job ${job.id} type=${job.name}`,
    );
    // Intentionally a no-op stub; delivery channels wired in task 29.1.
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
