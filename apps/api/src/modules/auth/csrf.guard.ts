import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME } from '@bls/shared';

/** Error code for a missing/mismatched CSRF token. */
export const CSRF_INVALID = 'CSRF_INVALID';

/**
 * Double-submit CSRF guard for cookie-authenticated mutating endpoints
 * (/auth/refresh, /auth/logout). Because the refresh token rides in a cookie the
 * browser attaches automatically, these endpoints require the caller to also
 * echo the CSRF token (read from a non-httpOnly cookie by client script) in a
 * request header. The guard passes only when the header value is present and
 * equals the CSRF cookie value (Req 1.13).
 *
 * Requires `cookie-parser` so `request.cookies` is populated.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    const cookies = (req.cookies ?? {}) as Record<string, string>;
    const cookieToken = cookies[CSRF_COOKIE_NAME];
    const headerToken = req.header(CSRF_HEADER_NAME);

    if (!cookieToken || !headerToken || cookieToken !== headerToken) {
      throw new ForbiddenException(CSRF_INVALID);
    }
    return true;
  }
}
