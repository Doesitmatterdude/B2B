import type { ConnectionOptions, JobsOptions } from 'bullmq';
import IORedis, { type RedisOptions } from 'ioredis';

/**
 * BullMQ / Redis configuration (design "Reliable Asynchronous Processing" >
 * BullMQ job queue). Jobs run on the same Redis the app already uses
 * (Memorystore in production). Because BullMQ persists job state in Redis, an
 * in-flight job survives an API/worker process restart and resumes rather than
 * being lost (Req 25.3).
 */

/** Canonical queue names. */
export const QUEUE_NAMES = {
  /** Delivers Admin/Worker notifications (WhatsApp -> SMS -> web push). */
  NOTIFICATIONS: 'bls.notifications',
  /** Repeatable incremental analytics daily rollup (Req 18, 25.4). */
  ANALYTICS_ROLLUP: 'bls.analytics-rollup',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

/** DI tokens for the shared Redis connection and queue port. */
export const REDIS_CONNECTION = Symbol('REDIS_CONNECTION');
export const NOTIFICATION_QUEUE = Symbol('NOTIFICATION_QUEUE');
export const QUEUE_PORT = Symbol('QUEUE_PORT');

/**
 * Default options applied to every enqueued job: durable retry with exponential
 * backoff so transient delivery failures are retried automatically (Req 25.2),
 * and bounded retention so completed/failed jobs do not grow Redis unbounded.
 * `removeOnFail: false`-style retention keeps the last failures for inspection.
 */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 1_000 },
  removeOnComplete: { age: 24 * 3_600, count: 1_000 },
  removeOnFail: { age: 7 * 24 * 3_600 },
};

/**
 * Build the ioredis options BullMQ requires. `maxRetriesPerRequest: null` and
 * `enableReadyCheck: false` are mandated by BullMQ for blocking commands used by
 * its workers; otherwise BullMQ throws on startup.
 */
export function buildRedisOptions(url: string): RedisOptions {
  return {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}

/** Create a Redis connection for BullMQ from a redis:// URL. */
export function createRedisConnection(url: string): IORedis {
  return new IORedis(url, buildRedisOptions(url));
}

/**
 * Narrow an {@link IORedis} instance to BullMQ's `ConnectionOptions`. The repo
 * may resolve two compatible ioredis versions (our direct dependency and the one
 * BullMQ pulls in); they are runtime-identical, so this cast bridges the
 * duplicated type identities at the queue/worker construction sites.
 */
export function asConnection(client: IORedis): ConnectionOptions {
  return client as unknown as ConnectionOptions;
}

/**
 * Abstraction over the underlying queue so the transactional-outbox relay can
 * enqueue work without a hard dependency on BullMQ. The production
 * implementation ({@link BullQueuePort}) is backed by a BullMQ `Queue`; tests
 * substitute an in-memory fake to exercise at-least-once delivery and restart
 * semantics deterministically without a live Redis.
 */
export interface QueuePort {
  /** Enqueue a durable job. Resolves once the job is accepted by the queue. */
  add(jobName: string, data: unknown, opts?: JobsOptions): Promise<void>;
}
