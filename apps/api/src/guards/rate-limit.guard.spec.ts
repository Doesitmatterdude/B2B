import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/configuration';
import { RateLimitGuard } from './rate-limit.guard';
import type { RateLimitStore } from './rate-limit.store';
import type { TokenBucketState } from './token-bucket';

/**
 * Unit tests for the rate-limit guard (task 28.1, Req 22.1). Uses an in-memory
 * fake store (mirroring the auth tests' fake-store approach) and a deterministic
 * clock so the admit/reject/replenish behaviour is verified without a real
 * Redis.
 */

class FakeStore implements RateLimitStore {
  readonly map = new Map<string, TokenBucketState>();
  async load(key: string): Promise<TokenBucketState | null> {
    return this.map.get(key) ?? null;
  }
  async save(key: string, state: TokenBucketState): Promise<void> {
    this.map.set(key, state);
  }
}

function fakeConfig(capacity: number, refillPerSecond: number): ConfigService<AppConfig, true> {
  return {
    get: () => ({ capacity, refillPerSecond }),
  } as unknown as ConfigService<AppConfig, true>;
}

interface FakeReq {
  user?: { userId: string };
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}

function ctxFor(req: FakeReq): { context: ExecutionContext; headers: Record<string, string> } {
  const resHeaders: Record<string, string> = {};
  const response = {
    setHeader: (k: string, v: string) => {
      resHeaders[k] = v;
    },
  };
  const context = {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return { context, headers: resHeaders };
}

function buildGuard(
  capacity: number,
  refillPerSecond: number,
): { guard: RateLimitGuard; store: FakeStore; setNow: (n: number) => void } {
  const store = new FakeStore();
  const guard = new RateLimitGuard(fakeConfig(capacity, refillPerSecond), store);
  let clock = 0;
  guard.now = () => clock;
  return { guard, store, setNow: (n) => (clock = n) };
}

describe('RateLimitGuard', () => {
  it('admits requests up to capacity then rejects with RATE_LIMITED (Req 22.1)', async () => {
    const { guard } = buildGuard(3, 1);
    const req: FakeReq = { user: { userId: 'u1' }, headers: {} };
    const { context } = ctxFor(req);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });

  it('sets a Retry-After header when rejecting', async () => {
    const { guard } = buildGuard(1, 1);
    const req: FakeReq = { user: { userId: 'u2' }, headers: {} };
    const first = ctxFor(req);
    await guard.canActivate(first.context);

    const second = ctxFor(req);
    await expect(guard.canActivate(second.context)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect(Number(second.headers['Retry-After'])).toBeGreaterThanOrEqual(1);
  });

  it('replenishes tokens after enough time passes (until tokens replenish)', async () => {
    const { guard, setNow } = buildGuard(1, 1);
    const req: FakeReq = { user: { userId: 'u3' }, headers: {} };

    await guard.canActivate(ctxFor(req).context); // spend the only token
    await expect(guard.canActivate(ctxFor(req).context)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });

    setNow(1_000); // 1s later -> 1 token refilled
    await expect(guard.canActivate(ctxFor(req).context)).resolves.toBe(true);
  });

  it('keys authenticated requests by userId (separate buckets per user)', async () => {
    const { guard } = buildGuard(1, 1);
    const u1: FakeReq = { user: { userId: 'a' }, headers: {} };
    const u2: FakeReq = { user: { userId: 'b' }, headers: {} };

    await expect(guard.canActivate(ctxFor(u1).context)).resolves.toBe(true);
    // Different user has its own full bucket.
    await expect(guard.canActivate(ctxFor(u2).context)).resolves.toBe(true);
    // u1 is now exhausted.
    await expect(guard.canActivate(ctxFor(u1).context)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });

  it('falls back to source IP for unauthenticated requests', async () => {
    const { guard, store } = buildGuard(1, 1);
    const req: FakeReq = { headers: {}, ip: '203.0.113.7' };
    await guard.canActivate(ctxFor(req).context);
    expect([...store.map.keys()]).toContain('ratelimit:ip:203.0.113.7');
  });

  it('prefers X-Forwarded-For when present for the IP identifier', async () => {
    const { guard, store } = buildGuard(1, 1);
    const req: FakeReq = {
      headers: { 'x-forwarded-for': '198.51.100.9, 10.0.0.1' },
      ip: '10.0.0.1',
    };
    await guard.canActivate(ctxFor(req).context);
    expect([...store.map.keys()]).toContain('ratelimit:ip:198.51.100.9');
  });
});
