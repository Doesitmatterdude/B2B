import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service';

/** Roles recognised by the isolation layer (mirrors @bls/shared Role enum). */
export type ContextRole = 'ADMIN' | 'DELIVERY_BOY' | 'TAGGER' | 'PACKER';

/**
 * The authenticated request context that drives two-axis Row-Level Security.
 *
 * - `tenantId`    — the Operator Tenant id (always required, Req 3.7).
 * - `role`        — used by role-aware RLS policies to branch tenant-only (Admin)
 *                   vs tenant+client (Worker).
 * - `clientScope` — the worker's authorized client ids; REQUIRED for Worker roles
 *                   (Req 3.3, 3.7). Ignored for Admin.
 */
export interface RequestContext {
  tenantId: string;
  role: ContextRole;
  clientScope?: string[];
}

/** Error code surfaced when tenant/client context cannot be resolved (Req 3.7). */
export const NO_TENANT_CONTEXT = 'NO_TENANT_CONTEXT';

@Injectable()
export class ContextService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Run `fn` inside a Prisma interactive transaction whose transaction-local
   * Postgres session variables (`app.tenant_id`, `app.role`, `app.client_scope`)
   * have been set so the role-aware RLS policies apply (design "Session-Variable
   * Pattern").
   *
   * Session variables are set via PARAMETERIZED `set_config(..., true)` — never
   * string interpolation / `$executeRawUnsafe` — eliminating SQL-injection surface
   * (design Security; Req 3.2). The third `set_config` argument `true` scopes the
   * value to this transaction only, so values never bleed across pooled
   * connections or requests.
   *
   * Fails closed (throws `NO_TENANT_CONTEXT`) when no tenant is present, or when a
   * Worker role carries no client scope (Req 3.7).
   */
  async runInContext<T>(
    ctx: RequestContext,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!ctx?.tenantId) {
      throw new ForbiddenException(NO_TENANT_CONTEXT); // Req 3.7
    }

    const isWorker = ctx.role !== 'ADMIN';
    if (isWorker && (!ctx.clientScope || ctx.clientScope.length === 0)) {
      // A Worker with no resolvable client scope must be denied (Req 3.7).
      throw new ForbiddenException(NO_TENANT_CONTEXT);
    }

    // CSV of UUIDs, parsed back with string_to_array(...) in the RLS policy.
    // Empty string for Admin (the Worker policy NULLIFs '' so the uuid[] cast
    // never errors).
    const clientScopeCsv = (ctx.clientScope ?? []).join(',');

    return this.prisma.$transaction(async (tx) => {
      // Parameterized set_config — NO string interpolation (injection-safe).
      await tx.$queryRaw`select set_config('app.tenant_id', ${ctx.tenantId}, true)`;
      await tx.$queryRaw`select set_config('app.role', ${ctx.role}, true)`;
      await tx.$queryRaw`select set_config('app.client_scope', ${clientScopeCsv}, true)`;
      return fn(tx);
    });
  }
}
