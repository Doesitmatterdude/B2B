import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { AppConfig } from '../config/configuration';
import { AppException } from '../common/errors/error-codes';
import type { AuthPrincipal } from '../modules/auth/auth-user.lookup';
import { RATE_LIMIT_STORE, type RateLimitStore } from './rate-limit.store';
import { consumeToken, type TokenBucketParams } from './token-bucket';

/** Redis key namespace for per-identifier rate-limit buckets. */
const KEY_PREFIX = 'ratelimit:';

/**
 * Redis token-bucket rate-limit guard (design "Request Lifecycle and Layering"
 * — the `RateLimitGuard` stage; Req 22.1).
 *
 * Each request spends one token from a bucket keyed by the **client
 * identifier**: the authenticated `userId` when present, otherwise the source
 * IP. When the bucket is exhausted the request is rejected with `RATE_LIMITED`
 * (HTTP 429) and a `Retry-After` header, "until tokens replenish". Capacity and
 * refill rate are configurable (`RATE_LIMIT_CAPACITY`,
 * `RATE_LIMIT_REFILL_PER_SECOND`).
 *
 * Registered as a global guard AFTER {@link JwtAuthGuard}/`RolesGuard` so that
 * `request.user` (set by the JWT guard) is available for per-user keying;
 * unauthenticated/`@Public()` routes (e.g. login/OTP) fall back to per-IP
 * keying, which is exactly what protects those endpoints from abuse. The bucket
 * arithmetic lives in the pure {@link consumeToken} helper; this guard only does
 * I/O (identity resolution + Redis read/modify/write).
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  /** Overridable clock — tests substitute a deterministic source. */
  now: () => number = () => Date.now();

  private readonly params: TokenBucketParams;

  constructor(
    config: ConfigService<AppConfig, true>,
    @Inject(RATE_LIMIT_STORE) private readonly store: RateLimitStore,
  ) {
    const { capacity, refillPerSecond } = config.get('rateLimit', {
      infer: true,
    });
    this.params = { capacity, refillPerSecond };
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Only HTTP traffic is rate limited; other transports pass through.
    if (context.getType() !== 'http') return true;

    const http = context.switchToHttp();
    const request = http.getRequest<Request & { user?: AuthPrincipal }>();
    const response = http.getResponse<Response>();

    const identifier = this.resolveIdentifier(request);
    const key = `${KEY_PREFIX}${identifier}`;
    const nowMs = this.now();

    const previous = await this.store.load(key);
    const result = consumeToken(previous, this.params, nowMs);

    // Persist for at least as long as a full refill from empty would take, so an
    // idle identifier is eventually reclaimed without losing limiting accuracy.
    const ttlSeconds =
      this.params.refillPerSecond > 0
        ? Math.ceil(this.params.capacity / this.params.refillPerSecond) + 1
        : 60;
    await this.store.save(key, result.state, ttlSeconds);

    if (!result.allowed) {
      const retryAfterSeconds = Number.isFinite(result.retryAfterMs)
        ? Math.max(1, Math.ceil(result.retryAfterMs / 1000))
        : 60;
      response.setHeader('Retry-After', String(retryAfterSeconds));
      throw new AppException('RATE_LIMITED', {
        detail: `Rate limit exceeded. Retry after ${retryAfterSeconds}s.`,
      });
    }

    return true;
  }

  /**
   * Resolve the client identifier: the authenticated `userId` when the request
   * carries an authenticated principal, otherwise the source IP (Req 22.1).
   */
  private resolveIdentifier(request: Request & { user?: AuthPrincipal }): string {
    const userId = request.user?.userId;
    if (userId) return `user:${userId}`;
    return `ip:${this.resolveIp(request)}`;
  }

  /** Best-effort source IP, honouring a proxy `X-Forwarded-For` when present. */
  private resolveIp(request: Request): string {
    const forwarded = request.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
    if (Array.isArray(forwarded) && forwarded.length > 0) {
      return forwarded[0];
    }
    return request.ip ?? request.socket?.remoteAddress ?? 'unknown';
  }
}
