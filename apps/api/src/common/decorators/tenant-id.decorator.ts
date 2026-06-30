import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AuthPrincipal } from '../../modules/auth/auth-user.lookup';

/**
 * `@TenantId()` — inject the Operator Tenant id from the authenticated principal
 * (design "Tenant Isolation & RLS"). Convenience for handlers/services that need
 * the tenant axis to build a {@link RequestContext} for `runInContext`.
 */
export const TenantId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest<{ user?: AuthPrincipal }>();
    return request.user?.tenantId;
  },
);
