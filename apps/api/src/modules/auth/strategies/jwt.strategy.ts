import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { AppConfig } from '../../../config/configuration';
import type { AccessClaims } from '../token.service';
import type { AuthPrincipal } from '../auth-user.lookup';

/**
 * Passport JWT strategy for protected endpoints (Req 1.6). Validates the access
 * token from the `Authorization: Bearer` header against the access secret and
 * maps its claims to the {@link AuthPrincipal} attached to `request.user`,
 * which downstream guards (RolesGuard) and the tenancy layer consume.
 *
 * Expired/invalid access tokens are rejected by passport-jwt with 401 before a
 * handler runs (`ignoreExpiration: false`).
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(config: ConfigService<AppConfig, true>) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get('auth', { infer: true }).jwtAccessSecret,
    });
  }

  /** Map validated access claims to the request principal. */
  validate(payload: AccessClaims): AuthPrincipal {
    return {
      userId: payload.sub,
      tenantId: payload.tenantId,
      role: payload.role,
      clientScope: payload.clientScope ?? [],
    };
  }
}
