import {
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { SetMetadata } from '@nestjs/common';
import { TOKEN_INVALID } from '../modules/auth/token.service';

/** Metadata key marking a route as publicly accessible (skips JWT auth). */
export const IS_PUBLIC_KEY = 'bls:isPublic';

/**
 * `@Public()` — mark a route (e.g. the auth endpoints) as not requiring a valid
 * access token, so the globally-registered {@link JwtAuthGuard} lets it through.
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(IS_PUBLIC_KEY, true);

/**
 * JWT authentication guard (design "Request Lifecycle and Layering" — the
 * `JwtAuthGuard` stage). Wraps the passport `jwt` strategy: it verifies the
 * `Authorization: Bearer` access token and attaches the resolved
 * {@link AuthPrincipal} to `request.user`. Expired/invalid tokens are rejected
 * with `TOKEN_INVALID` (HTTP 401, Req 1.6).
 *
 * Registered globally in `app.module.ts`; routes decorated with {@link Public}
 * (the auth endpoints) bypass it.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    return super.canActivate(context);
  }

  /** Normalize passport failures to the stable `TOKEN_INVALID` error (Req 1.6). */
  handleRequest<TUser = unknown>(err: unknown, user: TUser): TUser {
    if (err || !user) {
      throw new UnauthorizedException(TOKEN_INVALID);
    }
    return user;
  }
}
