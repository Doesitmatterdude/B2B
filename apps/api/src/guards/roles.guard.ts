import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@bls/shared';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { AppException } from '../common/errors/error-codes';
import { TOKEN_INVALID } from '../modules/auth/token.service';
import type { AuthPrincipal } from '../modules/auth/auth-user.lookup';

/**
 * Route-level RBAC guard (design "Request Lifecycle and Layering" — the
 * `RolesGuard` stage; the first of three RBAC checkpoints). It reads the
 * `@Roles(...)` metadata for the handler/controller and the authenticated
 * principal attached by {@link JwtAuthGuard}, then grants access iff the
 * principal's role is among the permitted roles (Req 2.1, 2.2).
 *
 * Because the permitted-role list for an action-guarded route is derived from
 * the shared permission matrix (`rolesForAction(action)`), the decision this
 * guard reaches for a (role, action) pair is identical to the decision the
 * service layer's {@link RbacService} reaches for the same pair — the route and
 * service layers cannot drift (design Property 19).
 *
 * Routes without `@Roles` metadata are unrestricted at this layer (authn still
 * applies via {@link JwtAuthGuard}).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    // No @Roles metadata => no role restriction at the route layer.
    if (!required || required.length === 0) return true;

    const request = context
      .switchToHttp()
      .getRequest<{ user?: AuthPrincipal }>();
    const user = request.user;

    // Reaching a role-gated route without an authenticated principal is a 401.
    if (!user) {
      throw new UnauthorizedException(TOKEN_INVALID);
    }

    if (!required.includes(user.role)) {
      throw new AppException('FORBIDDEN_ROLE', {
        detail: `Role ${user.role} may not access this resource.`,
      });
    }
    return true;
  }
}
