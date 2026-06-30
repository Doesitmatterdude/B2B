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
  createBagSchema,
  updateBagStatusSchema,
  type Bag,
  type BagTotals,
  type CreateBag,
  type UpdateBagStatus,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { BagsService } from './bags.service';

/**
 * Bag management controller (design API Design rows for `bags`:
 * `POST /clients/:id/bags`, `PATCH /bags/:id/status`,
 * `GET /clients/:id/bag-totals`). Thin by design — it validates input with the
 * shared `@bls/shared` Zod schemas via {@link ZodValidationPipe} and delegates
 * all logic to {@link BagsService}.
 *
 * `@Roles('ADMIN')` gates every route at the route-guard layer (Req 2.6, 7.1);
 * the service re-checks the capability and Postgres RLS enforces tenant scope.
 */
@Controller()
@Roles('ADMIN')
export class BagsController {
  constructor(private readonly bags: BagsService) {}

  /** POST /clients/:id/bags — assign a bag (Hostel/PG only) (Req 7.1, 7.2, 7.4). */
  @Post('clients/:id/bags')
  @HttpCode(201)
  assign(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(createBagSchema)) body: CreateBag,
  ): Promise<Bag> {
    return this.bags.assign(principal, id, body);
  }

  /** PATCH /bags/:id/status — activate/inactivate a bag (Req 7.7). */
  @Patch('bags/:id/status')
  setStatus(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(updateBagStatusSchema)) body: UpdateBagStatus,
  ): Promise<Bag> {
    return this.bags.setStatus(principal, id, body);
  }

  /** GET /clients/:id/bag-totals — per-bag + per-client + overall totals (Req 7.8). */
  @Get('clients/:id/bag-totals')
  bagTotals(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<BagTotals> {
    return this.bags.bagTotals(principal, id);
  }
}
