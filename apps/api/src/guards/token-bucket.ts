/**
 * Pure token-bucket algorithm (design "Secure access" — Redis token bucket;
 * Req 22.1).
 *
 * Kept deliberately side-effect free so the rate-limit math is unit-testable in
 * isolation: the {@link RateLimitGuard} owns the I/O (reading/writing bucket
 * state in Redis and resolving the client identifier) and delegates every
 * arithmetic decision to {@link consumeToken} here.
 *
 * Model: a bucket holds up to `capacity` tokens and refills continuously at
 * `refillPerSecond`. Each admitted request costs `cost` tokens (default 1). When
 * the bucket cannot cover the cost the request is rejected and the caller is
 * told how long until enough tokens replenish (`retryAfterMs`) — this is the
 * `RATE_LIMITED` (HTTP 429) "until tokens replenish" behaviour of Req 22.1.
 */

/** Static configuration of a bucket. */
export interface TokenBucketParams {
  /** Maximum number of tokens the bucket can hold (burst size). */
  readonly capacity: number;
  /** Tokens added per second (the sustained request rate). */
  readonly refillPerSecond: number;
}

/** Mutable per-identifier bucket state persisted between requests. */
export interface TokenBucketState {
  /** Tokens available as of {@link lastRefillMs}. */
  readonly tokens: number;
  /** Epoch-millis timestamp the {@link tokens} value was computed at. */
  readonly lastRefillMs: number;
}

/** Outcome of attempting to spend tokens from a bucket. */
export interface TokenBucketResult {
  /** True when the request is admitted (enough tokens were available). */
  readonly allowed: boolean;
  /** The bucket state to persist after this attempt. */
  readonly state: TokenBucketState;
  /** When rejected, ms until enough tokens replenish to admit the request; 0 when allowed. */
  readonly retryAfterMs: number;
}

/**
 * Refill a bucket to reflect elapsed wall-clock time, capping at `capacity`.
 * A first-ever observation (no prior state) starts full, so a fresh identifier
 * is never penalised.
 */
export function refill(
  state: TokenBucketState | null | undefined,
  params: TokenBucketParams,
  nowMs: number,
): TokenBucketState {
  if (!state) {
    return { tokens: params.capacity, lastRefillMs: nowMs };
  }
  // Guard against clock skew / out-of-order timestamps: never run time backward.
  const elapsedMs = Math.max(0, nowMs - state.lastRefillMs);
  const refilled = (elapsedMs / 1000) * params.refillPerSecond;
  const tokens = Math.min(params.capacity, state.tokens + refilled);
  return { tokens, lastRefillMs: nowMs };
}

/**
 * Attempt to spend `cost` tokens from `state` at time `nowMs`.
 *
 * Returns whether the request is admitted, the new state to persist, and — when
 * rejected — the ms until the bucket holds enough tokens again. `cost` is
 * clamped to at least 1 so a malformed cost cannot bypass the limiter.
 */
export function consumeToken(
  state: TokenBucketState | null | undefined,
  params: TokenBucketParams,
  nowMs: number,
  cost = 1,
): TokenBucketResult {
  const spend = Math.max(1, cost);
  const refilled = refill(state, params, nowMs);

  if (refilled.tokens >= spend) {
    return {
      allowed: true,
      state: { tokens: refilled.tokens - spend, lastRefillMs: nowMs },
      retryAfterMs: 0,
    };
  }

  const deficit = spend - refilled.tokens;
  const retryAfterMs =
    params.refillPerSecond > 0
      ? Math.ceil((deficit / params.refillPerSecond) * 1000)
      : Number.POSITIVE_INFINITY;

  // Rejected: tokens are unchanged (we did not spend), but advance the refill
  // clock so subsequent calls accrue from `nowMs`.
  return {
    allowed: false,
    state: { tokens: refilled.tokens, lastRefillMs: nowMs },
    retryAfterMs,
  };
}
