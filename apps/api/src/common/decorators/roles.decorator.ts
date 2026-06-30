import { SetMetadata } from '@nestjs/common';
import { Role } from '@bls/shared';

/** Reflector metadata key under which a route's permitted roles are stored. */
export const ROLES_KEY = 'bls:roles';

/**
 * `@Roles(...roles)` — declare the roles permitted to invoke a route handler (or
 * every handler on a controller). Read by {@link RolesGuard} at the route layer
 * (design "Auth & RBAC", Req 2.1, 2.2).
 *
 * To keep the route guard and service layer consistent (design Property 19),
 * derive the role list from the shared permission matrix, e.g.
 * `@Roles(...rolesForAction('STAGE_1_COUNT'))`.
 */
export const Roles = (...roles: Role[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, roles);
