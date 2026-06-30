import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { AppConfig } from '../../config/configuration';
import { AUTH_CACHE_STORE, type AuthCacheStore } from './auth-cache.store';
import type { AuthPrincipal, AuthRole } from './auth-user.lookup';

/** Claims carried by an access JWT (drives RBAC + two-axis RLS context). */
export interface AccessClaims {
  sub: string;
  tenantId: string;
  role: AuthRole;
  clientScope: string[];
}

/** Claims carried by a refresh JWT (identifies its rotation family + member). */
export interface RefreshClaims {
  sub: string;
  tenantId: string;
  familyId: string;
  jti: string;
}

/** Result of issuing/rotating a session. */
export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

/** Error codes (mirrors design Error Handling table). */
export const AUTH_INVALID = 'AUTH_INVALID';
export const TOKEN_INVALID = 'TOKEN_INVALID';
export const REFRESH_REUSE_DETECTED = 'REFRESH_REUSE_DETECTED';

const CURRENT_FIELD = '__current';
const PRINCIPAL_FIELD = '__principal';


/** Parse a TTL string ('15m', '7d', '900') into whole seconds. */
export function parseTtlSeconds(ttl: string): number {
  const m = /^(\d+)\s*([smhd])?$/.exec(ttl.trim());
  if (!m) throw new Error(`invalid TTL: ${ttl}`);
  const n = Number(m[1]);
  switch (m[2]) {
    case 's':
    case undefined:
      return n;
    case 'm':
      return n * 60;
    case 'h':
      return n * 3_600;
    case 'd':
      return n * 86_400;
    default:
      return n;
  }
}

/** SHA-256 hex digest used to store refresh tokens hashed at rest (Req 1.x). */
function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Constant-time comparison of two hex digests of equal length. */
function hashesEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}


/**
 * Token service (design "Auth & RBAC"): issues short-lived access JWTs (15m) and
 * long-lived refresh JWTs (7d). Refresh tokens are stored HASHED in a
 * Redis-backed **Token Family** index and are one-time-use:
 *
 *  - issue (login / OTP verify) opens a new family with one member (Req 1.1, 1.3)
 *  - a successful refresh ROTATES — it issues a fresh refresh token and
 *    invalidates the presented one (Req 1.5, 1.11)
 *  - presenting a rotated-out (already-used) refresh token is treated as theft:
 *    it is rejected and the ENTIRE family is revoked (Req 1.12)
 *  - logout revokes the whole family (Req 1.10)
 *
 * The family index is a single Redis hash per family: each member jti maps to
 * the hash of its refresh token; `__current` names the active jti and
 * `__principal` carries the access-claim principal. Deleting the hash revokes
 * the family.
 */
@Injectable()
export class TokenService {
  private readonly accessSecret: string;
  private readonly refreshSecret: string;
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlSeconds: number;

  constructor(
    private readonly jwt: JwtService,
    config: ConfigService<AppConfig, true>,
    @Inject(AUTH_CACHE_STORE) private readonly store: AuthCacheStore,
  ) {
    const auth = config.get('auth', { infer: true });
    this.accessSecret = auth.jwtAccessSecret;
    this.refreshSecret = auth.jwtRefreshSecret;
    this.accessTtlSeconds = parseTtlSeconds(auth.accessTtl);
    this.refreshTtlSeconds = parseTtlSeconds(auth.refreshTtl);
  }

  private familyKey(familyId: string): string {
    return `auth:rf:${familyId}`;
  }


  /** Sign an access JWT (15m) from a principal. */
  private signAccess(principal: AuthPrincipal): string {
    const claims: AccessClaims = {
      sub: principal.userId,
      tenantId: principal.tenantId,
      role: principal.role,
      clientScope: principal.clientScope ?? [],
    };
    return this.jwt.sign(claims, {
      secret: this.accessSecret,
      expiresIn: this.accessTtlSeconds,
    });
  }

  /** Sign a refresh JWT (7d) for a given family member. */
  private signRefresh(
    principal: AuthPrincipal,
    familyId: string,
    jti: string,
  ): string {
    const claims: RefreshClaims = {
      sub: principal.userId,
      tenantId: principal.tenantId,
      familyId,
      jti,
    };
    return this.jwt.sign(claims, {
      secret: this.refreshSecret,
      expiresIn: this.refreshTtlSeconds,
    });
  }

  /**
   * Issue a brand-new access+refresh pair, opening a fresh Token Family. Used by
   * Admin login (Req 1.1) and Worker OTP verify (Req 1.3).
   */
  async issue(principal: AuthPrincipal): Promise<IssuedTokens> {
    const familyId = randomUUID();
    const jti = randomUUID();
    const refreshToken = this.signRefresh(principal, familyId, jti);
    const key = this.familyKey(familyId);
    await this.store.hset(key, {
      [jti]: sha256(refreshToken),
      [CURRENT_FIELD]: jti,
      [PRINCIPAL_FIELD]: JSON.stringify(principal),
    });
    await this.store.expire(key, this.refreshTtlSeconds);
    return {
      accessToken: this.signAccess(principal),
      refreshToken,
      expiresInSeconds: this.accessTtlSeconds,
    };
  }


  /** Verify a refresh JWT's signature/expiry, returning its claims. */
  private async verifyRefresh(token: string): Promise<RefreshClaims> {
    try {
      return await this.jwt.verifyAsync<RefreshClaims>(token, {
        secret: this.refreshSecret,
      });
    } catch {
      throw new UnauthorizedException(TOKEN_INVALID);
    }
  }

  /**
   * Rotate a refresh token (Req 1.5, 1.11, 1.12). On success, issues a NEW
   * access+refresh pair, invalidates the presented refresh token, and keeps the
   * family alive. Reuse of a rotated-out member revokes the whole family.
   */
  async rotate(presentedToken: string): Promise<IssuedTokens> {
    const claims = await this.verifyRefresh(presentedToken);
    const key = this.familyKey(claims.familyId);
    const family = await this.store.hgetall(key);

    // No family => already revoked / expired / logged out. Reject.
    if (!family || Object.keys(family).length === 0) {
      throw new UnauthorizedException(TOKEN_INVALID);
    }

    const current = family[CURRENT_FIELD];
    const storedHash = family[claims.jti];
    const presentedHash = sha256(presentedToken);

    // Presented jti is not the active member => it was rotated out (or forged).
    // Treat as token theft: revoke the entire family (Req 1.12).
    if (claims.jti !== current) {
      await this.store.del(key);
      throw new UnauthorizedException(REFRESH_REUSE_DETECTED);
    }

    // Active member, but the stored hash must match the presented token.
    if (!storedHash || !hashesEqual(storedHash, presentedHash)) {
      await this.store.del(key);
      throw new UnauthorizedException(REFRESH_REUSE_DETECTED);
    }

    const principal = JSON.parse(family[PRINCIPAL_FIELD]) as AuthPrincipal;
    const newJti = randomUUID();
    const newRefresh = this.signRefresh(principal, claims.familyId, newJti);

    // One-time-use rotation: add the new member, point __current at it, and
    // invalidate the presented member so any later replay is reuse (Req 1.11).
    await this.store.hset(key, {
      [newJti]: sha256(newRefresh),
      [CURRENT_FIELD]: newJti,
    });
    await this.store.hdel(key, claims.jti);
    await this.store.expire(key, this.refreshTtlSeconds);

    return {
      accessToken: this.signAccess(principal),
      refreshToken: newRefresh,
      expiresInSeconds: this.accessTtlSeconds,
    };
  }


  /**
   * Revoke the entire Token Family associated with a refresh token (logout —
   * Req 1.10). Idempotent and forgiving: a malformed/expired token still results
   * in a successful logout (best effort), so clients can always clear state.
   */
  async revokeFamily(presentedToken: string): Promise<void> {
    let claims: RefreshClaims;
    try {
      claims = await this.jwt.verifyAsync<RefreshClaims>(presentedToken, {
        secret: this.refreshSecret,
      });
    } catch {
      return; // nothing to revoke for an unverifiable token
    }
    await this.store.del(this.familyKey(claims.familyId));
  }

  /** Verify an access JWT, returning its claims or throwing TOKEN_INVALID. */
  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      return await this.jwt.verifyAsync<AccessClaims>(token, {
        secret: this.accessSecret,
      });
    } catch {
      throw new UnauthorizedException(TOKEN_INVALID);
    }
  }
}
