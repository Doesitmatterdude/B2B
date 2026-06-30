import { Global, Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

/**
 * Audit module (Req 20). Wires the append-only Audit_Log read controller and the
 * {@link AuditService} append/list primitives.
 *
 * Marked `@Global` and exporting {@link AuditService} so any domain module (e.g.
 * the lots backward-override path) and the globally-registered
 * {@link AuditInterceptor} can append audit records without re-importing this
 * module. Its data-access dependencies (`ContextService`, `TenancyService`) are
 * already provided globally.
 */
@Global()
@Module({
  controllers: [AuditController],
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
