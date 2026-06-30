import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  lotQuerySchema,
  lotTransitionSchema,
  type AckDiscrepancyResult,
  type LotBoardCard,
  type LotQuery,
  type LotTransition,
  type LotTransitionResult,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { LotsService } from './lots.service';

/**
 * Lots controller (design API Design rows for `lots`). Exposes the wash-pipeline
 * lifecycle transitions and the status board introduced with task 18.2.
 *
 * Routes are gated to plant roles + Admin at the route layer; {@link LotsService}
 * re-checks the role and enforces forward-by-one + discrepancy-block rules, and
 * Postgres RLS scopes every read/write to the tenant + client.
 */
@Controller('lots')
@Roles('ADMIN', 'TAGGER', 'PACKER', 'DELIVERY_BOY')
export class LotsController {
  constructor(private readonly lots: LotsService) {}

  /** GET /lots?status= — lots in a lifecycle status (Kanban / queues — Req 13.1). */
  @Get()
  board(
    @CurrentUser() principal: AuthPrincipal,
    @Query(new ZodValidationPipe(lotQuerySchema)) query: LotQuery,
  ): Promise<LotBoardCard[]> {
    return this.lots.board(principal, query.status);
  }

  /** POST /lots/:id/transition — advance lifecycle by exactly one (Req 13.*). */
  @Post(':id/transition')
  @HttpCode(200)
  transition(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(lotTransitionSchema)) body: LotTransition,
  ): Promise<LotTransitionResult> {
    return this.lots.transition(principal, id, body);
  }

  /** POST /lots/:id/ack-discrepancy — Admin clears a discrepancy block (Req 12.5). */
  @Post(':id/ack-discrepancy')
  @Roles('ADMIN')
  @HttpCode(200)
  acknowledgeDiscrepancy(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AckDiscrepancyResult> {
    return this.lots.acknowledgeDiscrepancy(principal, id);
  }
}
