import { Role } from '@bls/shared';

/**
 * The resolved per-request isolation context (design "Tenant Isolation & RLS" >
 * Session-Variable Pattern). Carries the two isolation axes plus the role used
 * by the role-aware RLS policies:
 *
 *  - `tenantId`    — Operator Tenant id (tenant axis; always required, Req 3.7)
 *  - `role`        — branches RLS tenant-only (Admin) vs tenant+client (Worker)
 *  - `clientScope` — the worker's authorized client ids (Client Scope axis,
 *                    Req 3.3); empty for Admin (tenant-wide aggregation)
 *
 * This is the value consumed by `ContextService.runInContext(...)`, which sets
 * the transaction-local Postgres session variables the policies read. Its shape
 * is intentionally identical to `ContextService.RequestContext`.
 */
export interface RequestContext {
  readonly tenantId: string;
  readonly role: Role;
  readonly clientScope: string[];
}

/** True for the three worker roles (everything except ADMIN). */
export function isWorkerRole(role: Role): boolean {
  return role !== 'ADMIN';
}
