import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  complaintStatusChangeSchema,
  createComplaintSchema,
  type Complaint,
  type ComplaintStatusChange,
  type CreateComplaint,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { ComplaintsService } from './complaints.service';

/**
 * Complaints controller (design API rows for `complaints`; Req 15). Thin by
 * design — validates input with the shared `@bls/shared` Zod schemas via
 * {@link ZodValidationPipe} and delegates all logic to {@link ComplaintsService}.
 *
 * `@Roles('ADMIN')` gates every route at the route-guard layer; the service
 * re-checks the `COMPLAINT_MANAGE` capability and Postgres RLS scopes the tenant.
 */
@Controller('complaints')
@Roles('ADMIN')
export class ComplaintsController {
  constructor(private readonly complaints: ComplaintsService) {}

  /** POST /complaints — log a complaint on behalf of a client (Req 15.1). */
  @Post()
  @HttpCode(201)
  create(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(createComplaintSchema)) body: CreateComplaint,
  ): Promise<Complaint> {
    return this.complaints.create(principal, body);
  }

  /** GET /complaints — list complaints for the tenant (Req 15). */
  @Get()
  list(@CurrentUser() principal: AuthPrincipal): Promise<Complaint[]> {
    return this.complaints.list(principal);
  }

  /** PATCH /complaints/:id/status — change status with acting Admin + UTC (Req 15.2, 15.3). */
  @Patch(':id/status')
  changeStatus(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(complaintStatusChangeSchema))
    body: ComplaintStatusChange,
  ): Promise<Complaint> {
    return this.complaints.changeStatus(principal, id, body);
  }
}
