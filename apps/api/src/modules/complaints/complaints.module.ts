import { Module } from '@nestjs/common';
import { ComplaintsController } from './complaints.controller';
import { ComplaintsService } from './complaints.service';

/**
 * Complaints module (Req 15). Wires the complaint-management controller +
 * service for the Admin-only complaint log (create on behalf of a client, list,
 * and Open / In Progress / Resolved status changes recording the acting Admin +
 * UTC timestamp).
 *
 * Its data-access dependencies (the global `ContextService`, `@Global`
 * `RbacModule`, and `TenancyModule`) are provided globally, so no extra imports
 * are required. Exported so the Client 360 view can reuse the service.
 */
@Module({
  controllers: [ComplaintsController],
  providers: [ComplaintsService],
  exports: [ComplaintsService],
})
export class ComplaintsModule {}
