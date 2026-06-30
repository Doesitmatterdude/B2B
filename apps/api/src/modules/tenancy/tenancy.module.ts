import { Global, Module } from '@nestjs/common';
import { TenancyService } from './tenancy.service';

/**
 * Tenancy module (Req 3). Exposes the {@link TenancyService} that resolves the
 * per-request {@link RequestContext} (tenant + role + worker client scope) and
 * performs service-layer ownership checks. Marked `@Global` so domain modules
 * can resolve context and wrap data access in `ContextService.runInContext`
 * without re-importing.
 */
@Global()
@Module({
  providers: [TenancyService],
  exports: [TenancyService],
})
export class TenancyModule {}
