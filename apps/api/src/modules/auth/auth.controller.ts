import {
  Body,
  Controller,
  HttpCode,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';
import {
  adminLoginSchema,
  authSessionSchema,
  CSRF_COOKIE_NAME,
  logoutResponseSchema,
  otpRequestResponseSchema,
  otpRequestSchema,
  otpVerifySchema,
  REFRESH_COOKIE_NAME,
  type AuthSession,
  type LogoutResponse,
  type OtpRequestResponse,
} from '@bls/shared';
import type { AppConfig } from '../../config/configuration';
import { Public } from '../../guards/jwt-auth.guard';
import { AuthService, type SessionResult } from './auth.service';
import { CsrfGuard } from './csrf.guard';
import { parseTtlSeconds, TOKEN_INVALID } from './token.service';


/**
 * Auth controller (design "Auth & RBAC", API Design). Exposes the five auth
 * endpoints. The refresh token is delivered ONLY via an httpOnly + Secure +
 * SameSite cookie (never in a JSON body or local storage — Req 1.13); the access
 * token is returned in the body for in-memory client storage; a CSRF token is
 * set in a readable cookie and echoed by the client on cookie-authenticated
 * mutating endpoints (/auth/refresh, /auth/logout).
 *
 * Marked `@Public()` so the globally-registered {@link JwtAuthGuard} lets these
 * unauthenticated endpoints through (login/OTP issue the very tokens auth needs;
 * refresh/logout authenticate via the refresh cookie + CSRF, not an access JWT).
 */
@Public()
@Controller('auth')
export class AuthController {
  private readonly cookieSecure: boolean;
  private readonly cookieDomain: string;
  private readonly refreshTtlSeconds: number;

  constructor(
    private readonly auth: AuthService,
    config: ConfigService<AppConfig, true>,
  ) {
    const a = config.get('auth', { infer: true });
    this.cookieSecure = a.cookieSecure;
    this.cookieDomain = a.cookieDomain;
    this.refreshTtlSeconds = parseTtlSeconds(a.refreshTtl);
  }

  /** Shared cookie attributes: httpOnly+Secure+SameSite=strict (Req 1.13). */
  private refreshCookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.cookieSecure,
      sameSite: 'strict',
      domain: this.cookieDomain,
      path: '/',
      maxAge: this.refreshTtlSeconds * 1_000,
    };
  }

  /** CSRF cookie is readable by client script (NOT httpOnly) by design. */
  private csrfCookieOptions(): CookieOptions {
    return {
      httpOnly: false,
      secure: this.cookieSecure,
      sameSite: 'strict',
      domain: this.cookieDomain,
      path: '/',
      maxAge: this.refreshTtlSeconds * 1_000,
    };
  }


  /** Set the refresh + CSRF cookies and shape the JSON session response. */
  private writeSession(res: Response, session: SessionResult): AuthSession {
    res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, this.refreshCookieOptions());
    res.cookie(CSRF_COOKIE_NAME, session.csrfToken, this.csrfCookieOptions());
    return authSessionSchema.parse({
      accessToken: session.accessToken,
      expiresInSeconds: session.expiresInSeconds,
      csrfToken: session.csrfToken,
    });
  }

  /** POST /auth/login — Admin email/password (Req 1.1, 1.7). */
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    const { email, password } = adminLoginSchema.parse(body);
    return this.writeSession(res, await this.auth.login(email, password));
  }

  /** POST /auth/otp/request — Worker OTP request (Req 1.2, 1.8, 1.14). */
  @Post('otp/request')
  @HttpCode(200)
  async requestOtp(
    @Body() body: unknown,
    @Req() req: Request,
  ): Promise<OtpRequestResponse> {
    const { phone } = otpRequestSchema.parse(body);
    await this.auth.requestOtp(phone, this.sourceIp(req));
    return otpRequestResponseSchema.parse({ status: 'ok' });
  }

  /** POST /auth/otp/verify — Worker OTP verify (Req 1.3, 1.4, 1.9). */
  @Post('otp/verify')
  @HttpCode(200)
  async verifyOtp(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    const { phone, otp } = otpVerifySchema.parse(body);
    return this.writeSession(res, await this.auth.verifyOtp(phone, otp));
  }


  /** POST /auth/refresh — rotate refresh (cookie + CSRF) (Req 1.5, 1.11-1.13). */
  @Post('refresh')
  @HttpCode(200)
  @UseGuards(CsrfGuard)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    const token = this.readRefreshCookie(req);
    if (!token) throw new UnauthorizedException(TOKEN_INVALID);
    return this.writeSession(res, await this.auth.refresh(token));
  }

  /** POST /auth/logout — revoke the refresh family (cookie + CSRF) (Req 1.10). */
  @Post('logout')
  @HttpCode(200)
  @UseGuards(CsrfGuard)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LogoutResponse> {
    await this.auth.logout(this.readRefreshCookie(req));
    res.clearCookie(REFRESH_COOKIE_NAME, { path: '/', domain: this.cookieDomain });
    res.clearCookie(CSRF_COOKIE_NAME, { path: '/', domain: this.cookieDomain });
    return logoutResponseSchema.parse({ status: 'ok' });
  }

  /** Read the refresh token from the httpOnly cookie (requires cookie-parser). */
  private readRefreshCookie(req: Request): string | undefined {
    const cookies = (req.cookies ?? {}) as Record<string, string>;
    return cookies[REFRESH_COOKIE_NAME];
  }

  /** Resolve the source network identifier for per-IP throttling (Req 1.14). */
  private sourceIp(req: Request): string {
    return (
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown'
    );
  }
}
