import { Global, Module } from '@nestjs/common';
import { RbacService } from './rbac.service';

/**
 * RBAC module (Req 2). Exposes the matrix-driven {@link RbacService} used by the
 * service layer and by the route-level {@link RolesGuard}. Marked `@Global` so
 * any domain module can inject {@link RbacService} for service-layer role checks
 * without re-importing.
 */
@Global()
@Module({
  providers: [RbacService],
  exports: [RbacService],
})
export class RbacModule {}
