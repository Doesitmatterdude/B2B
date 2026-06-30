import { Controller, Get, Query } from '@nestjs/common';
import { auditQuerySchema, type AuditLogPage, type AuditQuery } from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { AuditService } from './audit.service';

/**
 * Audit controller (design API row `audit`; Req 20). Exposes a single
 * read-only, Admin-only endpoint over the append-only Audit_Log. There is no
 * write/update/delete route by design — records are appended internally by the
 * {@link AuditInterceptor} and explicit service calls, and the database denies
 * any modification (Req 20.2).
 *
 * `@Roles('ADMIN')` gates the route at the route-guard layer; the service
 * re-checks the Admin role and Postgres RLS scopes the read to the tenant.
 */
@Controller('audit')
@Roles('ADMIN')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** GET /audit — paginated, filterable read of the audit log (Req 20.1). */
  @Get()
  list(
    @CurrentUser() principal: AuthPrincipal,
    @Query(new ZodValidationPipe(auditQuerySchema)) query: AuditQuery,
  ): Promise<AuditLogPage> {
    return this.audit.list(principal, query);
  }
}
