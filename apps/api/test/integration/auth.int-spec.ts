import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
  REFRESH_COOKIE_NAME,
} from '@bls/shared';
import { AuthController } from '../../src/modules/auth/auth.controller';
import { AuthService } from '../../src/modules/auth/auth.service';
import { TokenService } from '../../src/modules/auth/token.service';
import { OtpService } from '../../src/modules/auth/otp.service';
import { CsrfGuard } from '../../src/modules/auth/csrf.guard';
import { AUTH_CACHE_STORE } from '../../src/modules/auth/auth-cache.store';
import { AUTH_USER_LOOKUP } from '../../src/modules/auth/auth-user.lookup';
import {
  OTP_SMS_CHANNEL,
  OTP_WHATSAPP_CHANNEL,
} from '../../src/modules/auth/channels/otp-channel';
import {
  CapturingOtpChannel,
  FakeUserLookup,
  InMemoryAuthCacheStore,
  fakeConfigService,
} from '../support/auth-fakes';

/** Parse a supertest Set-Cookie array into a name->value map and raw entries. */
function parseSetCookie(header: string[] | undefined): {
  values: Record<string, string>;
  raw: Record<string, string>;
} {
  const values: Record<string, string> = {};
  const raw: Record<string, string> = {};
  for (const line of header ?? []) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq);
    values[name] = pair.slice(eq + 1);
    raw[name] = line;
  }
  return { values, raw };
}

/** Build a Cookie request header from a name->value map. */
function cookieHeader(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}


const ADMIN_EMAIL = 'admin@bucato.example';
const ADMIN_PASSWORD = 'correct horse battery staple';
const WORKER_PHONE = '+919876543210';

interface Harness {
  app: INestApplication;
  store: InMemoryAuthCacheStore;
  users: FakeUserLookup;
  whatsapp: CapturingOtpChannel;
  sms: CapturingOtpChannel;
}

async function buildApp(opts: { whatsappFails?: boolean } = {}): Promise<Harness> {
  const store = new InMemoryAuthCacheStore();
  const users = new FakeUserLookup();
  const whatsapp = new CapturingOtpChannel('WHATSAPP', opts.whatsappFails ?? false);
  const sms = new CapturingOtpChannel('SMS');

  users.addAdmin(ADMIN_EMAIL, {
    userId: 'admin-1',
    tenantId: 'tenant-1',
    role: 'ADMIN',
    passwordHash: await argon2.hash(ADMIN_PASSWORD, { type: argon2.argon2id }),
  });
  users.addWorker(WORKER_PHONE, {
    userId: 'worker-1',
    tenantId: 'tenant-1',
    role: 'DELIVERY_BOY',
    clientScope: ['client-1'],
  });

  const moduleRef = await Test.createTestingModule({
    imports: [JwtModule.register({}), PassportModule],
    controllers: [AuthController],
    providers: [
      AuthService,
      TokenService,
      OtpService,
      CsrfGuard,
      { provide: ConfigService, useValue: fakeConfigService() },
      { provide: AUTH_CACHE_STORE, useValue: store },
      { provide: AUTH_USER_LOOKUP, useValue: users },
      { provide: OTP_WHATSAPP_CHANNEL, useValue: whatsapp },
      { provide: OTP_SMS_CHANNEL, useValue: sms },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  app.use(cookieParser());
  await app.init();
  return { app, store, users, whatsapp, sms };
}

function codeFrom(channel: CapturingOtpChannel): string {
  return /\b(\d{6})\b/.exec(channel.last!.message)![1];
}


describe('Auth flows (integration)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await buildApp();
  });
  afterEach(async () => {
    await h.app.close();
  });

  it('logs an Admin in and sets an httpOnly+Secure+SameSite refresh cookie (Req 1.1, 1.13)', async () => {
    const res = await request(h.app.getHttpServer())
      .post('/auth/login')
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
      .expect(200);

    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.expiresInSeconds).toBe(15 * 60);
    expect(res.body.csrfToken).toEqual(expect.any(String));
    // The refresh token is NEVER in the body (Req 1.13).
    expect(JSON.stringify(res.body)).not.toContain('bls_refresh_token');

    const { raw } = parseSetCookie(res.headers['set-cookie']);
    expect(raw[REFRESH_COOKIE_NAME]).toContain('HttpOnly');
    expect(raw[REFRESH_COOKIE_NAME]).toContain('Secure');
    expect(raw[REFRESH_COOKIE_NAME]).toMatch(/SameSite=Strict/i);
    // CSRF cookie must be readable by client script (NOT httpOnly).
    expect(raw[CSRF_COOKIE_NAME]).toBeDefined();
    expect(raw[CSRF_COOKIE_NAME]).not.toContain('HttpOnly');
  });

  it('rejects bad Admin credentials with a generic 401 (Req 1.1)', async () => {
    await request(h.app.getHttpServer())
      .post('/auth/login')
      .send({ email: ADMIN_EMAIL, password: 'wrong' })
      .expect(401)
      .expect((r) => expect(r.body.message).toBe('AUTH_INVALID'));
  });

  it('requests and verifies an OTP via WhatsApp (Req 1.2, 1.3)', async () => {
    await request(h.app.getHttpServer())
      .post('/auth/otp/request')
      .set('x-forwarded-for', '198.51.100.1')
      .send({ phone: WORKER_PHONE })
      .expect(200)
      .expect((r) => expect(r.body.status).toBe('ok'));

    expect(h.whatsapp.sent.length).toBe(1);
    const code = codeFrom(h.whatsapp);

    const res = await request(h.app.getHttpServer())
      .post('/auth/otp/verify')
      .send({ phone: WORKER_PHONE, otp: code })
      .expect(200);
    expect(res.body.accessToken).toEqual(expect.any(String));
    const { raw } = parseSetCookie(res.headers['set-cookie']);
    expect(raw[REFRESH_COOKIE_NAME]).toContain('HttpOnly');
  });

  it('falls back to SMS when WhatsApp delivery fails (Req 1.2)', async () => {
    const h2 = await buildApp({ whatsappFails: true });
    await request(h2.app.getHttpServer())
      .post('/auth/otp/request')
      .set('x-forwarded-for', '198.51.100.2')
      .send({ phone: WORKER_PHONE })
      .expect(200);
    expect(h2.whatsapp.sent.length).toBe(0);
    expect(h2.sms.sent.length).toBe(1);
    await h2.app.close();
  });

  it('does not send an OTP for an unregistered phone (Req 1.8)', async () => {
    await request(h.app.getHttpServer())
      .post('/auth/otp/request')
      .set('x-forwarded-for', '198.51.100.3')
      .send({ phone: '+910000000000' })
      .expect(200)
      .expect((r) => expect(r.body.status).toBe('ok'));
    expect(h.whatsapp.sent.length).toBe(0);
    expect(h.sms.sent.length).toBe(0);
  });
});


describe('Refresh rotation, reuse detection, logout, CSRF (integration)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await buildApp();
  });
  afterEach(async () => {
    await h.app.close();
  });

  async function login(): Promise<{
    cookies: Record<string, string>;
    csrfToken: string;
  }> {
    const res = await request(h.app.getHttpServer())
      .post('/auth/login')
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
      .expect(200);
    const { values } = parseSetCookie(res.headers['set-cookie']);
    return { cookies: values, csrfToken: res.body.csrfToken };
  }

  it('rotates the refresh token and detects reuse, revoking the family (Req 1.5, 1.11, 1.12)', async () => {
    const { cookies, csrfToken } = await login();
    const server = h.app.getHttpServer();

    // First refresh rotates -> new refresh cookie issued.
    const r1 = await request(server)
      .post('/auth/refresh')
      .set('Cookie', cookieHeader(cookies))
      .set(CSRF_HEADER_NAME, csrfToken)
      .expect(200);
    const rotated = parseSetCookie(r1.headers['set-cookie']);
    expect(rotated.values[REFRESH_COOKIE_NAME]).not.toBe(
      cookies[REFRESH_COOKIE_NAME],
    );

    // Reusing the ORIGINAL (now rotated-out) refresh cookie is rejected...
    await request(server)
      .post('/auth/refresh')
      .set('Cookie', cookieHeader(cookies))
      .set(CSRF_HEADER_NAME, csrfToken)
      .expect(401)
      .expect((r) => expect(r.body.message).toBe('REFRESH_REUSE_DETECTED'));

    // ...and the whole family is revoked: the rotated (current) token also fails.
    const newCookies = { ...cookies, ...rotated.values };
    await request(server)
      .post('/auth/refresh')
      .set('Cookie', cookieHeader(newCookies))
      .set(CSRF_HEADER_NAME, rotated.values[CSRF_COOKIE_NAME] ?? csrfToken)
      .expect(401);
  });

  it('logout revokes the refresh family (Req 1.10)', async () => {
    const { cookies, csrfToken } = await login();
    const server = h.app.getHttpServer();

    await request(server)
      .post('/auth/logout')
      .set('Cookie', cookieHeader(cookies))
      .set(CSRF_HEADER_NAME, csrfToken)
      .expect(200);

    // The refresh token can no longer be used after logout.
    await request(server)
      .post('/auth/refresh')
      .set('Cookie', cookieHeader(cookies))
      .set(CSRF_HEADER_NAME, csrfToken)
      .expect(401);
  });


  it('requires a CSRF token on cookie-authenticated refresh (Req 1.13)', async () => {
    const { cookies } = await login();
    // No x-csrf-token header -> rejected by the double-submit CSRF guard.
    await request(h.app.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', cookieHeader(cookies))
      .expect(403)
      .expect((r) => expect(r.body.message).toBe('CSRF_INVALID'));

    // Mismatched header also rejected.
    await request(h.app.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', cookieHeader(cookies))
      .set(CSRF_HEADER_NAME, 'not-the-token')
      .expect(403);
  });

  it('locks OTP login for a phone after 5 consecutive failures (Req 1.9)', async () => {
    const server = h.app.getHttpServer();
    await request(server)
      .post('/auth/otp/request')
      .set('x-forwarded-for', '198.51.100.10')
      .send({ phone: WORKER_PHONE })
      .expect(200);

    // A code guaranteed NOT to match the issued OTP.
    const real = codeFrom(h.whatsapp);
    const wrong = real === '000001' ? '000002' : '000001';

    // 5 wrong attempts each return the generic 401.
    for (let i = 0; i < 5; i++) {
      await request(server)
        .post('/auth/otp/verify')
        .send({ phone: WORKER_PHONE, otp: wrong })
        .expect(401)
        .expect((r) => expect(r.body.message).toBe('AUTH_INVALID'));
    }

    // The 6th attempt is locked out (423), regardless of correctness.
    await request(server)
      .post('/auth/otp/verify')
      .send({ phone: WORKER_PHONE, otp: wrong })
      .expect(423)
      .expect((r) => expect(r.body.message).toBe('AUTH_LOCKED'));
  });

  it('throttles OTP requests per source IP beyond the configured limit (Req 1.14)', async () => {
    const server = h.app.getHttpServer();
    const ip = '203.0.113.55';
    // ipRateLimit = 10: first 10 succeed.
    for (let i = 0; i < 10; i++) {
      await request(server)
        .post('/auth/otp/request')
        .set('x-forwarded-for', ip)
        .send({ phone: WORKER_PHONE })
        .expect(200);
    }
    // 11th request from the same IP is throttled.
    await request(server)
      .post('/auth/otp/request')
      .set('x-forwarded-for', ip)
      .send({ phone: WORKER_PHONE })
      .expect(429)
      .expect((r) => expect(r.body.message).toBe('OTP_IP_THROTTLED'));
  });
});
