import {
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import {
  DEFAULT_JOB_OPTIONS,
  QUEUE_NAMES,
  REDIS_CONNECTION,
  asConnection,
} from './queue.config';

/**
 * Registers REPEATABLE BullMQ jobs (design "Analytics Rollup as a Scheduled
 * Job"). Repeatable jobs are persisted in Redis by BullMQ, so the schedule
 * survives a process restart and resumes without losing its cadence (Req 25.3,
 * 25.4).
 *
 * The analytics daily rollup processor itself is implemented in task 25.1; this
 * scheduler establishes the durable daily trigger that processor will consume.
 */
@Injectable()
export class JobScheduler implements OnModuleInit {
  private readonly logger = new Logger(JobScheduler.name);
  private rollupQueue?: Queue;

  constructor(
    @Inject(REDIS_CONNECTION) private readonly connection: IORedis,
  ) {}

  async onModuleInit(): Promise<void> {
    this.rollupQueue = new Queue(QUEUE_NAMES.ANALYTICS_ROLLUP, {
      connection: asConnection(this.connection),
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });
    await this.registerRepeatableJobs();
  }

  /**
   * Register the daily analytics rollup as a repeatable job. Idempotent: BullMQ
   * de-duplicates repeatable jobs by name + repeat options, so re-registering on
   * each boot does not create duplicate schedules.
   */
  async registerRepeatableJobs(): Promise<void> {
    if (!this.rollupQueue) return;
    // Daily at 00:15 UTC — process the previous UTC day's delta (Req 18, 25.4).
    await this.rollupQueue.add(
      'daily-rollup',
      { kind: 'ANALYTICS_DAILY_ROLLUP' },
      { repeat: { pattern: '15 0 * * *' }, jobId: 'analytics-daily-rollup' },
    );
    this.logger.log('Registered repeatable analytics daily-rollup job');
  }

  async onModuleDestroy(): Promise<void> {
    await this.rollupQueue?.close();
  }
}
