import { Injectable } from '@nestjs/common';
import { Role } from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import {
  Action,
  roleCan,
  rolesForAction,
  ROLE_PERMISSIONS,
} from './permissions';

/**
 * Service-layer RBAC enforcement (design "Request Lifecycle and Layering" — the
 * second of three independent RBAC checkpoints, after the route guard and
 * before Postgres RLS).
 *
 * It reduces every decision to the shared {@link ROLE_PERMISSIONS} matrix via
 * {@link roleCan}, so the grant a service computes for a (role, action) pair is
 * identical to the grant the {@link RolesGuard} computes at the route layer
 * (design Property 19, Req 2.2-2.6).
 */
@Injectable()
export class RbacService {
  /** Does `role` permit `action`? (Pure, matrix-driven — Req 2.2.) */
  can(role: Role, action: Action): boolean {
    return roleCan(role, action);
  }

  /**
   * Assert that `role` may perform `action`, throwing the design's
   * `FORBIDDEN_ROLE` (HTTP 403) otherwise (Req 2.2). Services call this before
   * performing a role-gated operation.
   */
  assertCan(role: Role, action: Action): void {
    if (!this.can(role, action)) {
      throw new AppException('FORBIDDEN_ROLE', {
        detail: `Role ${role} may not perform ${action}.`,
      });
    }
  }

  /** The roles permitted to perform `action` (drives route `@Roles` metadata). */
  rolesForAction(action: Action): Role[] {
    return rolesForAction(action);
  }

  /** The full action set permitted for a role (e.g. for client capability hints). */
  actionsForRole(role: Role): Action[] {
    return [...(ROLE_PERMISSIONS[role] ?? new Set<Action>())];
  }
}
