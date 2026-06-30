import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  stage1SubmissionSchema,
  type Stage1Result,
  type Stage1Submission,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { Stage1PickupService } from './stage1-pickup.service';

/**
 * Counts controller (design API Design row `counts` → `POST /lots/stage1`). Thin
 * by design — it validates the submission with the shared `@bls/shared` Zod
 * schema via {@link ZodValidationPipe} and delegates all logic to the stage
 * services. Subsequent stages (2-4) are added to this controller in M3/M4.
 *
 * `@Roles('DELIVERY_BOY')` gates Stage 1 at the route-guard layer (Req 2.3, 8.1);
 * {@link Stage1PickupService} re-checks `STAGE_1_COUNT` + client scope and
 * Postgres RLS enforces tenant + client isolation.
 */
@Controller()
export class CountsController {
  constructor(private readonly stage1: Stage1PickupService) {}

  /** POST /lots/stage1 — record a pickup count, creating a Lot (Req 8.*). */
  @Post('lots/stage1')
  @Roles('DELIVERY_BOY')
  @HttpCode(201)
  stage1Pickup(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(stage1SubmissionSchema)) body: Stage1Submission,
  ): Promise<Stage1Result> {
    return this.stage1.submit(principal, body);
  }
}
