import fc from 'fast-check';
import {
  consumeToken,
  refill,
  type TokenBucketParams,
  type TokenBucketState,
} from './token-bucket';

/**
 * Unit + property tests for the pure token-bucket math (task 28.1, Req 22.1).
 * The Redis I/O is exercised separately in rate-limit.guard.spec.ts with a fake
 * store; here we pin the arithmetic that decides admit/reject and replenishment.
 */
describe('token-bucket', () => {
  const params: TokenBucketParams = { capacity: 5, refillPerSecond: 1 };

  it('starts full for a never-seen identifier (no prior state)', () => {
    const r = consumeToken(null, params, 1_000);
    expect(r.allowed).toBe(true);
    expect(r.state.tokens).toBe(4); // 5 capacity - 1 spent
  });

  it('admits requests until the bucket is exhausted, then rejects', () => {
    let state: TokenBucketState | null = null;
    const now = 10_000;
    for (let i = 0; i < params.capacity; i++) {
      const r = consumeToken(state, params, now);
      expect(r.allowed).toBe(true);
      state = r.state;
    }
    // Capacity tokens spent at the same instant => next is rejected.
    const blocked = consumeToken(state, params, now);
    expect(blocked.allowed).toBe(false);
    expect(blocked.state.tokens).toBeLessThan(1);
  });

  it('reports retryAfterMs to cover the token deficit when rejected', () => {
    // Empty bucket, refill 2/s: need 1 token => 500ms.
    const empty: TokenBucketState = { tokens: 0, lastRefillMs: 0 };
    const r = consumeToken(empty, { capacity: 10, refillPerSecond: 2 }, 0);
    expect(r.allowed).toBe(false);
    expect(r.retryAfterMs).toBe(500);
  });

  it('replenishes tokens over elapsed time but never exceeds capacity', () => {
    const empty: TokenBucketState = { tokens: 0, lastRefillMs: 0 };
    // 3 seconds at 1/s => 3 tokens available.
    const after3s = refill(empty, params, 3_000);
    expect(after3s.tokens).toBeCloseTo(3, 5);
    // 100 seconds caps at capacity (5), not 100.
    const capped = refill(empty, params, 100_000);
    expect(capped.tokens).toBe(params.capacity);
  });

  it('allows a previously-exhausted identifier once enough time passes', () => {
    const exhausted: TokenBucketState = { tokens: 0, lastRefillMs: 0 };
    // Still blocked immediately.
    expect(consumeToken(exhausted, params, 0).allowed).toBe(false);
    // Allowed after >= 1s (1 token refilled at 1/s).
    expect(consumeToken(exhausted, params, 1_000).allowed).toBe(true);
  });

  it('treats backward clock movement as zero elapsed time (no extra tokens)', () => {
    const state: TokenBucketState = { tokens: 2, lastRefillMs: 5_000 };
    const r = refill(state, params, 1_000); // now < lastRefillMs
    expect(r.tokens).toBe(2);
  });

  it('property: tokens always remain within [0, capacity]', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100 }), // capacity
        fc.integer({ min: 1, max: 50 }), // refillPerSecond
        fc.array(fc.integer({ min: 0, max: 10_000 }), { maxLength: 50 }), // inter-arrival ms
        (capacity, refillPerSecond, gaps) => {
          const p: TokenBucketParams = { capacity, refillPerSecond };
          let state: TokenBucketState | null = null;
          let now = 0;
          for (const gap of gaps) {
            now += gap;
            const r = consumeToken(state, p, now);
            expect(r.state.tokens).toBeGreaterThanOrEqual(0);
            expect(r.state.tokens).toBeLessThanOrEqual(capacity);
            state = r.state;
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
