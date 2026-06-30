import fc from 'fast-check';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { Role } from '@bls/shared';
import { RolesGuard } from '../../src/guards/roles.guard';
import { RbacService } from '../../src/modules/rbac/rbac.service';
import {
  ALL_ACTIONS,
  ALL_ROLES,
  type Action,
} from '../../src/modules/rbac/permissions';

// Feature: bucato-laundry-service, Property 19: RBAC permission consistency —
// For any (role, action) pair, access is granted if and only if the action
// belongs to that role's permitted action set, and this holds identically at
// the route-guard and service layers.
// Validates: Requirements 2.2, 2.3, 2.4, 2.5, 2.6

const rbac = new RbacService();

/**
 * Build a Reflector stand-in whose `getAllAndOverride(ROLES_KEY, ...)` returns
 * the roles permitted for `action` — exactly the `@Roles(...)` metadata an
 * action-guarded route declares via `rolesForAction(action)`. This is the only
 * Reflector method the guard calls.
 */
function reflectorForAction(action: Action): Reflector {
  const roles = rbac.rolesForAction(action);
  return {
    getAllAndOverride: () => roles,
  } as unknown as Reflector;
}

/** Minimal ExecutionContext exposing an authenticated principal with `role`. */
function contextForRole(role: Role): ExecutionContext {
  const request = { user: { userId: 'u', tenantId: 't', role, clientScope: [] } };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
}

/** Run the real RolesGuard for (role, action); true iff it grants access. */
function routeGuardGrants(role: Role, action: Action): boolean {
  const guard = new RolesGuard(reflectorForAction(action));
  try {
    return guard.canActivate(contextForRole(role));
  } catch {
    return false; // FORBIDDEN_ROLE / unauthorized => denied
  }
}

describe('Property 19: RBAC permission consistency', () => {
  it('grants (role, action) identically at the route-guard and service layers, matching the matrix', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<Role>(...(ALL_ROLES as Role[])),
        fc.constantFrom<Action>(...(ALL_ACTIONS as Action[])),
        (role, action) => {
          // Service-layer decision (RbacService.can).
          const serviceGrant = rbac.can(role, action);
          // Route-guard decision (real RolesGuard against rolesForAction metadata).
          const guardGrant = routeGuardGrants(role, action);

          // (1) The two layers must agree for every (role, action).
          expect(guardGrant).toBe(serviceGrant);

          // (2) Both must equal matrix membership (granted iff in permitted set).
          const inPermittedSet = rbac
            .actionsForRole(role)
            .includes(action);
          expect(serviceGrant).toBe(inPermittedSet);
          expect(guardGrant).toBe(inPermittedSet);
        },
      ),
      { numRuns: 200 },
    );
  });
});
