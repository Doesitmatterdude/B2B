import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import * as argon2 from 'argon2';
import {
  AUTH_USER_LOOKUP,
  type AuthPrincipal,
  type AuthUserLookup,
} from './auth-user.lookup';
import { OtpService } from './otp.service';
import { TokenService, type IssuedTokens, AUTH_INVALID } from './token.service';
import { AuditService } from '../audit/audit.service';

/** A session result plus the CSRF token the client must echo (Req 1.13). */
export interface SessionResult extends IssuedTokens {
  csrfToken: string;
}

/**
 * Auth service (design "Auth & RBAC"): orchestrates the credential checks and
 * delegates token issuance/rotation to {@link TokenService} and OTP handling to
 * {@link OtpService}.
 *
 *  - {@link login}    Admin email + Argon2id password verify (Req 1.1, 1.7)
 *  - {@link requestOtp} / {@link verifyOtp}  Worker OTP (Req 1.2-1.4, 1.8, 1.9, 1.14)
 *  - {@link refresh}  rotating refresh with reuse detection (Req 1.5, 1.11, 1.12)
 *  - {@link logout}   revoke the refresh family (Req 1.10)
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly tokens: TokenService,
    private readonly otp: OtpService,
    @Inject(AUTH_USER_LOOKUP) private readonly users: AuthUserLookup,
    @Optional() private readonly audit?: AuditService,
  ) {}

  /** A fresh, high-entropy CSRF token for the double-submit cookie scheme. */
  newCsrfToken(): string {
    return randomBytes(32).toString('hex');
  }

  /**
   * Admin login (Req 1.1). Verifies the password against the stored Argon2id
   * hash (Req 1.7). Returns a generic AUTH_INVALID for both unknown email and
   * bad password so the two cannot be distinguished.
   */
  async login(email: string, password: string): Promise<SessionResult> {
    const admin = await this.users.findAdminByEmail(email);
    const ok =
      admin !== null && (await this.safeVerify(admin.passwordHash, password));
    if (!admin || !ok) {
      throw new UnauthorizedException(AUTH_INVALID);
    }
    const issued = await this.tokens.issue({
      userId: admin.userId,
      tenantId: admin.tenantId,
      role: 'ADMIN',
    });
    this.recordAuthEvent({
      userId: admin.userId,
      tenantId: admin.tenantId,
      role: 'ADMIN',
    });
    return { ...issued, csrfToken: this.newCsrfToken() };
  }

  /** Argon2id verify that never throws on malformed hashes (returns false). */
  private async safeVerify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  /** Worker OTP request (Req 1.2, 1.8, 1.14) — always returns uniformly. */
  async requestOtp(phone: string, ip: string): Promise<void> {
    await this.otp.request(phone, ip);
  }

  /** Worker OTP verify -> issue a session (Req 1.3, 1.4, 1.9). */
  async verifyOtp(phone: string, code: string): Promise<SessionResult> {
    const principal = await this.otp.verify(phone, code);
    const issued = await this.tokens.issue(principal);
    this.recordAuthEvent(principal);
    return { ...issued, csrfToken: this.newCsrfToken() };
  }

  /** Rotate a refresh token (Req 1.5, 1.11, 1.12). */
  async refresh(refreshToken: string): Promise<SessionResult> {
    const issued = await this.tokens.rotate(refreshToken);
    return { ...issued, csrfToken: this.newCsrfToken() };
  }

  /** Logout: revoke the whole refresh family (Req 1.10). */
  async logout(refreshToken: string | undefined): Promise<void> {
    if (refreshToken) await this.tokens.revokeFamily(refreshToken);
  }

  /**
   * Append an authentication event to the immutable Audit_Log (Req 20.1).
   * Best-effort and fire-and-forget: a successful authentication must never be
   * blocked or failed by an audit-write error. The Audit_Log is tenant-scoped,
   * so the write runs in a tenant-only (Admin) RLS context regardless of the
   * authenticated principal's role; the acting user is preserved in
   * `actingUserId`. The audit dependency is optional so the auth module can be
   * exercised in isolation without the audit/data layer.
   */
  private recordAuthEvent(principal: AuthPrincipal): void {
    if (!this.audit) return;
    void this.audit
      .append(
        { tenantId: principal.tenantId, role: 'ADMIN', clientScope: [] },
        {
          actingUserId: principal.userId,
          action: 'AUTH',
          entity: 'User',
          entityId: principal.userId,
          metadata: { role: principal.role },
        },
      )
      .catch(() => {
        // Swallow: auditing is best-effort and never affects auth outcomes.
      });
  }
}
