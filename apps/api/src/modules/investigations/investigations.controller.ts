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
  createInvestigationSchema,
  investigationStatusChangeSchema,
  type CreateInvestigation,
  type Investigation,
  type InvestigationDetail,
  type InvestigationStatusChange,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { InvestigationsService } from './investigations.service';

/**
 * Investigations controller (design API rows for `investigations`; Req 14). Thin
 * by design — validates input with the shared `@bls/shared` Zod schemas via
 * {@link ZodValidationPipe} and delegates all logic to {@link InvestigationsService}.
 *
 * `@Roles('ADMIN')` gates every route at the route-guard layer (Req 14.6); the
 * service re-checks the Admin role and Postgres RLS scopes every read/write.
 */
@Controller('investigations')
@Roles('ADMIN')
export class InvestigationsController {
  constructor(private readonly investigations: InvestigationsService) {}

  /** GET /investigations — list all investigation cases (Req 14.1). */
  @Get()
  list(@CurrentUser() principal: AuthPrincipal): Promise<Investigation[]> {
    return this.investigations.list(principal);
  }

  /** GET /investigations/:id — a case with its event log (Req 14.3). */
  @Get(':id')
  get(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<InvestigationDetail> {
    return this.investigations.get(principal, id);
  }

  /** POST /investigations — manually open a case (Req 14.1). */
  @Post()
  @HttpCode(201)
  create(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(createInvestigationSchema))
    body: CreateInvestigation,
  ): Promise<Investigation> {
    return this.investigations.create(principal, body);
  }

  /** PATCH /investigations/:id/status — legal status transition (Req 14.3-14.5). */
  @Patch(':id/status')
  changeStatus(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(investigationStatusChangeSchema))
    body: InvestigationStatusChange,
  ): Promise<Investigation> {
    return this.investigations.changeStatus(principal, id, body);
  }
}
