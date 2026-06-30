import type { ExecutionContext } from '@nestjs/common';
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME } from '@bls/shared';
import { CsrfGuard, CSRF_INVALID } from './csrf.guard';

/**
 * Security-hardening regression tests for the double-submit CSRF guard
 * (task 30.1, Req 1.13). Cookie-authenticated mutating endpoints (/auth/refresh,
 * /auth/logout) require the caller to echo the CSRF token (read from a readable
 * cookie) in a request header; the guard admits only when header === cookie.
 */

interface FakeReq {
  cookies?: Record<string, string>;
  headers: Record<string, string | undefined>;
}

function ctxFor(req: FakeReq): ExecutionContext {
  const request = {
    cookies: req.cookies,
    header: (name: string) => req.headers[name.toLowerCase()],
  };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('CsrfGuard (Req 1.13)', () => {
  const guard = new CsrfGuard();

  it('admits when the header CSRF token equals the cookie CSRF token', () => {
    const token = 'a'.repeat(64);
    const ctx = ctxFor({
      cookies: { [CSRF_COOKIE_NAME]: token },
      headers: { [CSRF_HEADER_NAME]: token },
    });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('rejects when the CSRF header is missing', () => {
    const ctx = ctxFor({
      cookies: { [CSRF_COOKIE_NAME]: 'token-value' },
      headers: {},
    });
    expect(() => guard.canActivate(ctx)).toThrow(CSRF_INVALID);
  });

  it('rejects when the CSRF cookie is missing', () => {
    const ctx = ctxFor({
      cookies: {},
      headers: { [CSRF_HEADER_NAME]: 'token-value' },
    });
    expect(() => guard.canActivate(ctx)).toThrow(CSRF_INVALID);
  });

  it('rejects when header and cookie tokens differ (forged request)', () => {
    const ctx = ctxFor({
      cookies: { [CSRF_COOKIE_NAME]: 'cookie-token' },
      headers: { [CSRF_HEADER_NAME]: 'header-token' },
    });
    expect(() => guard.canActivate(ctx)).toThrow(CSRF_INVALID);
  });

  it('rejects when no cookies are present at all', () => {
    const ctx = ctxFor({ headers: { [CSRF_HEADER_NAME]: 'header-token' } });
    expect(() => guard.canActivate(ctx)).toThrow(CSRF_INVALID);
  });
});
