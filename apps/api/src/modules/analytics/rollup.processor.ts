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
  QUEUE_NAMES,
  REDIS_CONNECTION,
  asConnection,
} from '../jobs/queue.config';
import { AnalyticsService } from './analytics.service';

/**
 * DI token for the tenant-id provider the rollup iterates. Injecting it (rather
 * than hardcoding) mirrors the outbox relay's `listTenantIds` seam: this build
 * resolves the single seeded Operator Tenant from config, and a future
 * multi-operator build swaps the provider without touching the processor.
 */
export const ANALYTICS_TENANT_PROVIDER = Symbol('ANALYTICS_TENANT_PROVIDER');
export type AnalyticsTenantProvider = () => Promise<string[]>;

/**
 * Analytics rollup processor (Req 18.2, 25.4). The BullMQ WORKER consuming the
 * repeatable `daily-rollup` job that {@link JobScheduler} registers on the
 * {@link QUEUE_NAMES.ANALYTICS_ROLLUP} queue. On each tick it iterates the
 * tenants (like the outbox relay) and runs {@link AnalyticsService.runDailyRollup}
 * for each.
 *
 * Because BullMQ persists job + repeat state in Redis, a tick interrupted by a
 * process restart is re-delivered after restart rather than lost (Req 25.3); the
 * rollup itself is incremental + idempotent, so re-delivery cannot double-count.
 */
@Injectable()
export class RollupProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RollupProcessor.name);
  private worker?: Worker;

  constructor(
    @Inject(REDIS_CONNECTION) private readonly connection: IORedis,
    private readonly analytics: AnalyticsService,
    @Inject(ANALYTICS_TENANT_PROVIDER)
    private readonly listTenantIds: AnalyticsTenantProvider,
  ) {}

  onModuleInit(): void {
    this.worker = new Worker(
      QUEUE_NAMES.ANALYTICS_ROLLUP,
      async (job: Job) => this.handle(job),
      { connection: asConnection(this.connection), concurrency: 1 },
    );

    this.worker.on('failed', (job, err) => {
      this.logger.warn(
        `rollup job ${job?.id ?? '?'} failed (attempt ${
          job?.attemptsMade ?? 0
        }): ${err.message}`,
      );
    });
  }

  /** Run the incremental rollup for every tenant. Errors retry via BullMQ. */
  async handle(job: Job): Promise<void> {
    const tenantIds = await this.listTenantIds();
    this.logger.debug(
      `processing rollup job ${job.id} for ${tenantIds.length} tenant(s)`,
    );
    for (const tenantId of tenantIds) {
      const result = await this.analytics.runDailyRollup(tenantId);
      this.logger.log(
        `rollup tenant=${tenantId} buckets=${result.buckets} ` +
          `since=${result.since?.toISOString() ?? 'ALL'}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
