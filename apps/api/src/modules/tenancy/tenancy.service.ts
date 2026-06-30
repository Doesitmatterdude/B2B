import { Injectable } from '@nestjs/common';
import { Role } from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { isWorkerRole, type RequestContext } from './request-context';

/**
 * Tenancy service (Req 3): resolves the per-request {@link RequestContext} from
 * the authenticated principal and enforces service-layer ownership (client
 * scope) checks that complement the route-guard RBAC and the database RLS.
 *
 * Resolution rules (design "Tenant Isolation & RLS"):
 *  - The Operator Tenant id always comes from the principal; a request with no
 *    resolvable tenant is denied with `NO_TENANT_CONTEXT` (Req 3.7).
 *  - For Worker roles the Client Scope is the set of client ids the worker is
 *    assigned to (carried on the principal / access-token claims). A Worker with
 *    an empty scope is denied with `NO_TENANT_CONTEXT` (Req 3.7) — it would
 *    otherwise be unable to satisfy the worker RLS predicate.
 *  - Admin carries an empty client scope: the Admin RLS policy is tenant-only,
 *    enabling cross-client aggregation within the tenant (Req 3.4).
 *
 * The produced context is handed to `ContextService.runInContext(...)`, which
 * applies it as transaction-local Postgres session variables so the role-aware
 * RLS policies enforce both axes at the database boundary.
 */
@Injectable()
export class TenancyService {
  /**
   * Build the isolation {@link RequestContext} for a request from its principal.
   * Fails closed with `NO_TENANT_CONTEXT` (HTTP 403) when the tenant cannot be
   * resolved, or when a Worker has no client scope (Req 3.7).
   */
  resolveContext(principal: AuthPrincipal | undefined): RequestContext {
    if (!principal?.tenantId) {
      throw new AppException('NO_TENANT_CONTEXT', {
        detail: 'Request has no resolvable tenant context.',
      });
    }

    const role = principal.role as Role;
    const clientScope = this.resolveClientScope(principal);

    if (isWorkerRole(role) && clientScope.length === 0) {
      throw new AppException('NO_TENANT_CONTEXT', {
        detail: 'Worker has no assigned client scope.',
      });
    }

    return { tenantId: principal.tenantId, role, clientScope };
  }

  /**
   * A worker's Client Scope is the set of client ids they are assigned to,
   * resolved from the authenticated principal (access-token claims). Admins are
   * tenant-scoped only, so their client scope is empty.
   */
  private resolveClientScope(principal: AuthPrincipal): string[] {
    if (!isWorkerRole(principal.role as Role)) return [];
    // De-duplicate while preserving the assigned client ids.
    return [...new Set(principal.clientScope ?? [])];
  }

  /** Is `clientId` within the request context's authorized scope? */
  isClientInScope(ctx: RequestContext, clientId: string): boolean {
    // Admin spans every client within the tenant (Req 3.4); workers are limited
    // to their assigned client ids (Req 3.3).
    if (!isWorkerRole(ctx.role)) return true;
    return ctx.clientScope.includes(clientId);
  }

  /**
   * Service-layer ownership guard (Req 3.5, 3.8): assert that an operation on
   * `clientId` is permitted by the request context, throwing `CROSS_SCOPE`
   * (HTTP 403) otherwise. This complements — and never replaces — the database
   * RLS guarantee; it surfaces a clear error before a query is attempted.
   */
  assertClientInScope(ctx: RequestContext, clientId: string): void {
    if (!this.isClientInScope(ctx, clientId)) {
      throw new AppException('CROSS_SCOPE', {
        detail: 'Target client is outside the authorized scope.',
      });
    }
  }
}
