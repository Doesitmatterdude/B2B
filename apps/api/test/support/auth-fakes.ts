import type { AuthCacheStore } from '../../src/modules/auth/auth-cache.store';
import type {
  AdminCredential,
  AuthPrincipal,
  AuthUserLookup,
} from '../../src/modules/auth/auth-user.lookup';
import type { OtpDeliveryChannel } from '../../src/modules/auth/channels/otp-channel';

interface Entry {
  value?: string;
  hash?: Record<string, string>;
  expireAt?: number; // epoch ms, undefined = no expiry
  /** TTL (seconds) most recently applied to this key (for assertions). */
  lastTtlSeconds?: number;
}

/**
 * Deterministic in-memory {@link AuthCacheStore} for unit / property /
 * integration tests. Implements just enough Redis semantics (string + hash
 * values, TTL with lazy expiry) for the token and OTP services, without a live
 * Redis. A controllable clock lets tests advance time to exercise expiry,
 * lockouts and rate-limit windows.
 */
export class InMemoryAuthCacheStore implements AuthCacheStore {
  private readonly map = new Map<string, Entry>();
  now: () => number = () => Date.now();

  /** TTL (seconds) last applied to `key` via set/expire (test introspection). */
  lastTtl(key: string): number | undefined {
    return this.map.get(key)?.lastTtlSeconds;
  }

  private live(key: string): Entry | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expireAt !== undefined && e.expireAt <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    return e;
  }

  async get(key: string): Promise<string | null> {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    const e: Entry = { value };
    if (ttlSeconds && ttlSeconds > 0) {
      e.expireAt = this.now() + ttlSeconds * 1000;
      e.lastTtlSeconds = ttlSeconds;
    }
    this.map.set(key, e);
  }

  async del(...keys: string[]): Promise<void> {
    for (const k of keys) this.map.delete(k);
  }

  async incr(key: string): Promise<number> {
    const e = this.live(key) ?? {};
    const next = String(Number(e.value ?? '0') + 1);
    this.map.set(key, { ...e, value: next });
    return Number(next);
  }

  async expire(key: string, ttlSeconds: number): Promise<void> {
    const e = this.map.get(key);
    if (!e) return;
    e.expireAt = this.now() + ttlSeconds * 1000;
    e.lastTtlSeconds = ttlSeconds;
  }

  async ttl(key: string): Promise<number> {
    const e = this.live(key);
    if (!e) return -2;
    if (e.expireAt === undefined) return -1;
    return Math.ceil((e.expireAt - this.now()) / 1000);
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    return { ...(this.live(key)?.hash ?? {}) };
  }

  async hget(key: string, field: string): Promise<string | null> {
    return this.live(key)?.hash?.[field] ?? null;
  }

  async hset(key: string, values: Record<string, string>): Promise<void> {
    const e = this.live(key) ?? {};
    e.hash = { ...(e.hash ?? {}), ...values };
    this.map.set(key, e);
  }

  async hdel(key: string, ...fields: string[]): Promise<void> {
    const e = this.live(key);
    if (!e?.hash) return;
    for (const f of fields) delete e.hash[f];
  }
}


/** A capturing OTP channel that records sent messages and can be forced to fail. */
export class CapturingOtpChannel implements OtpDeliveryChannel {
  readonly sent: Array<{ phone: string; message: string }> = [];

  constructor(
    readonly name: string,
    private readonly fail = false,
  ) {}

  async send(phone: string, message: string): Promise<void> {
    if (this.fail) throw new Error(`${this.name} delivery failed`);
    this.sent.push({ phone, message });
  }

  /** The most recently sent message, or undefined. */
  get last(): { phone: string; message: string } | undefined {
    return this.sent[this.sent.length - 1];
  }
}

/**
 * In-memory {@link AuthUserLookup}. Seed admins (by email) and workers (by
 * normalized phone) for tests that exercise login and OTP flows.
 */
export class FakeUserLookup implements AuthUserLookup {
  readonly admins = new Map<string, AdminCredential>();
  readonly workers = new Map<string, AuthPrincipal>();

  addAdmin(email: string, cred: AdminCredential): void {
    this.admins.set(email.toLowerCase(), cred);
  }

  addWorker(phone: string, principal: AuthPrincipal): void {
    this.workers.set(phone, principal);
  }

  async findAdminByEmail(email: string): Promise<AdminCredential | null> {
    return this.admins.get(email.toLowerCase()) ?? null;
  }

  async findWorkerByPhone(phone: string): Promise<AuthPrincipal | null> {
    return this.workers.get(phone) ?? null;
  }
}


import type { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../src/config/configuration';

/** Default auth/otp config slices used by the service tests. */
export const TEST_AUTH = {
  jwtAccessSecret: 'test-access-secret-test-access-secret-123456',
  jwtRefreshSecret: 'test-refresh-secret-test-refresh-secret-123456',
  accessTtl: '15m',
  refreshTtl: '7d',
  csrfSecret: 'test-csrf-secret-test-csrf-secret-1234567890',
  cookieDomain: 'localhost',
  cookieSecure: true,
} satisfies AppConfig['auth'];

export const TEST_OTP = {
  length: 6,
  ttlSeconds: 300,
  maxFailures: 5,
  lockoutWindowSeconds: 900,
  ipRateLimit: 10,
  ipRateWindowSeconds: 900,
} satisfies AppConfig['otp'];

/**
 * Minimal {@link ConfigService} stand-in returning only the `auth` and `otp`
 * slices the token/OTP services read. Cast through `unknown` because we
 * implement just the `get` surface the services use.
 */
export function fakeConfigService(
  auth: AppConfig['auth'] = TEST_AUTH,
  otp: AppConfig['otp'] = TEST_OTP,
): ConfigService<AppConfig, true> {
  const tree: Partial<AppConfig> = { auth, otp };
  return {
    get: (key: keyof AppConfig) => tree[key],
  } as unknown as ConfigService<AppConfig, true>;
}
