import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AuthPrincipal } from '../../modules/auth/auth-user.lookup';

/**
 * `@ClientScope()` — inject the authenticated worker's authorized client ids
 * (the Client Scope axis used by role-aware RLS, Req 3.3). Empty for Admin (who
 * is tenant-scoped only). Handlers/services use it to build the
 * {@link RequestContext} for `runInContext`.
 */
export const ClientScope = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string[] => {
    const request = ctx.switchToHttp().getRequest<{ user?: AuthPrincipal }>();
    return request.user?.clientScope ?? [];
  },
);
