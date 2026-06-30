import { Inject, Injectable } from '@nestjs/common';
import type IORedis from 'ioredis';
import { REDIS_CONNECTION } from '../jobs/queue.config';

/**
 * Storage port for the auth module's ephemeral, Redis-backed state
 * (design "Auth & RBAC"): OTP codes + their 5-minute TTL, per-phone failure
 * counters and lockouts, per-IP OTP request rate limits, and the hashed
 * refresh-token **Token Family** index.
 *
 * Defining a narrow port (rather than depending on ioredis directly) keeps the
 * token/OTP services unit- and property-testable with a deterministic in-memory
 * fake, while production binds {@link RedisAuthCacheStore} over the shared
 * Memorystore/Redis connection.
 */
export interface AuthCacheStore {
  /** Get a string value, or null when absent/expired. */
  get(key: string): Promise<string | null>;
  /** Set a string value with an optional TTL (seconds). */
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  /** Delete one or more keys. */
  del(...keys: string[]): Promise<void>;
  /** Atomically increment an integer counter, returning the new value. */
  incr(key: string): Promise<number>;
  /** Set a TTL (seconds) on an existing key. */
  expire(key: string, ttlSeconds: number): Promise<void>;
  /** Remaining TTL in seconds (-2 missing, -1 no expiry), mirroring Redis. */
  ttl(key: string): Promise<number>;
  /** Read every field of a hash (empty object when the key is absent). */
  hgetall(key: string): Promise<Record<string, string>>;
  /** Read a single hash field, or null when absent. */
  hget(key: string, field: string): Promise<string | null>;
  /** Write one or more hash fields. */
  hset(key: string, values: Record<string, string>): Promise<void>;
  /** Delete one or more hash fields. */
  hdel(key: string, ...fields: string[]): Promise<void>;
}

/** DI token for the {@link AuthCacheStore} port. */
export const AUTH_CACHE_STORE = Symbol('AUTH_CACHE_STORE');

/**
 * Production {@link AuthCacheStore} backed by the shared ioredis connection
 * (Memorystore in prod). Thin delegation; all TTL/lockout/rate-limit semantics
 * live in the calling services.
 */
@Injectable()
export class RedisAuthCacheStore implements AuthCacheStore {
  constructor(@Inject(REDIS_CONNECTION) private readonly redis: IORedis) {}

  async get(key: string): Promise<string | null> {
    return this.redis.get(key);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds && ttlSeconds > 0) {
      await this.redis.set(key, value, 'EX', ttlSeconds);
    } else {
      await this.redis.set(key, value);
    }
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length) await this.redis.del(...keys);
  }

  async incr(key: string): Promise<number> {
    return this.redis.incr(key);
  }

  async expire(key: string, ttlSeconds: number): Promise<void> {
    await this.redis.expire(key, ttlSeconds);
  }

  async ttl(key: string): Promise<number> {
    return this.redis.ttl(key);
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return this.redis.hgetall(key);
  }

  async hget(key: string, field: string): Promise<string | null> {
    return this.redis.hget(key, field);
  }

  async hset(key: string, values: Record<string, string>): Promise<void> {
    await this.redis.hset(key, values);
  }

  async hdel(key: string, ...fields: string[]): Promise<void> {
    if (fields.length) await this.redis.hdel(key, ...fields);
  }
}
