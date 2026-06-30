import { Inject, Injectable } from '@nestjs/common';
import type IORedis from 'ioredis';
import { REDIS_CONNECTION } from '../modules/jobs/queue.config';
import type { TokenBucketState } from './token-bucket';

/**
 * Storage port for per-identifier token-bucket state (Req 22.1).
 *
 * Mirrors the auth module's `AuthCacheStore` pattern: depending on a narrow port
 * (rather than ioredis directly) keeps the {@link RateLimitGuard} unit-testable
 * with a deterministic in-memory fake, while production binds
 * {@link RedisRateLimitStore} over the shared Redis/Memorystore connection so a
 * single bucket is enforced across every API instance.
 */
export interface RateLimitStore {
  /** Load the persisted bucket state for `key`, or null when none exists yet. */
  load(key: string): Promise<TokenBucketState | null>;
  /**
   * Persist bucket state for `key` with a TTL (seconds) so idle identifiers are
   * eventually reclaimed (a fully-refilled bucket is indistinguishable from a
   * fresh one, so expiring it loses nothing).
   */
  save(key: string, state: TokenBucketState, ttlSeconds: number): Promise<void>;
}

/** DI token for the {@link RateLimitStore} port. */
export const RATE_LIMIT_STORE = Symbol('RATE_LIMIT_STORE');

/**
 * Production {@link RateLimitStore} backed by the shared ioredis connection
 * (Memorystore in prod). Bucket state is stored as a small hash (`tokens`,
 * `ts`) under a namespaced key with a TTL.
 */
@Injectable()
export class RedisRateLimitStore implements RateLimitStore {
  constructor(@Inject(REDIS_CONNECTION) private readonly redis: IORedis) {}

  async load(key: string): Promise<TokenBucketState | null> {
    const hash = await this.redis.hgetall(key);
    if (!hash || hash.tokens === undefined || hash.ts === undefined) {
      return null;
    }
    const tokens = Number(hash.tokens);
    const lastRefillMs = Number(hash.ts);
    if (!Number.isFinite(tokens) || !Number.isFinite(lastRefillMs)) {
      return null;
    }
    return { tokens, lastRefillMs };
  }

  async save(
    key: string,
    state: TokenBucketState,
    ttlSeconds: number,
  ): Promise<void> {
    await this.redis.hset(key, {
      tokens: String(state.tokens),
      ts: String(state.lastRefillMs),
    });
    await this.redis.expire(key, Math.max(1, Math.ceil(ttlSeconds)));
  }
}
