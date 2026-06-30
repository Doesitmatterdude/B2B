import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
} from '@nestjs/common';
import {
  upsertRateCardsSchema,
  type RateCard,
  type UpsertRateCards,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RateCardsService } from './rate-cards.service';

/**
 * Rate card controller (Requirement 23): `PUT /clients/:id/rate-cards` to upsert
 * per-client pricing and `GET /clients/:id/rate-cards` to list it. Thin by
 * design — it validates input with the shared `@bls/shared` Zod schemas via
 * {@link ZodValidationPipe} and delegates all logic to {@link RateCardsService}.
 *
 * SCOPE NOTE: billing/invoicing is out of scope (Req 23.1); these endpoints only
 * store rate-card data for future use (Req 23.2). `@Roles('ADMIN')` gates every
 * route at the route-guard layer; the service re-checks the capability and
 * Postgres RLS enforces tenant scope.
 */
@Controller()
@Roles('ADMIN')
export class RateCardsController {
  constructor(private readonly rateCards: RateCardsService) {}

  /** PUT /clients/:id/rate-cards — upsert per-client rate cards (Req 23.2). */
  @Put('clients/:id/rate-cards')
  upsert(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(upsertRateCardsSchema)) body: UpsertRateCards,
  ): Promise<RateCard[]> {
    return this.rateCards.upsert(principal, id, body);
  }

  /** GET /clients/:id/rate-cards — list a client's stored rate cards (Req 23.2). */
  @Get('clients/:id/rate-cards')
  list(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<RateCard[]> {
    return this.rateCards.list(principal, id);
  }
}
