import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AuthPrincipal } from '../../modules/auth/auth-user.lookup';

/**
 * `@CurrentUser()` — inject the authenticated {@link AuthPrincipal} attached to
 * the request by the JWT strategy / {@link JwtAuthGuard}. Optionally project a
 * single field, e.g. `@CurrentUser('userId') id: string`.
 */
export const CurrentUser = createParamDecorator(
  (field: keyof AuthPrincipal | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest<{ user?: AuthPrincipal }>();
    const user = request.user;
    if (!user) return undefined;
    return field ? user[field] : user;
  },
);
