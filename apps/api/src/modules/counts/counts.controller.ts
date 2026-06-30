import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  stage1SubmissionSchema,
  stage2SubmissionSchema,
  stage3SubmissionSchema,
  stage4SubmissionSchema,
  type DeliveryLotView,
  type PackerQueueItem,
  type PackingReconciliationView,
  type PackingSlip,
  type PendingItemSummary,
  type ResolvePendingResult,
  type Stage1Result,
  type Stage1Submission,
  type Stage2Result,
  type Stage2Submission,
  type Stage3Result,
  type Stage3Submission,
  type Stage4Result,
  type Stage4Submission,
  type TaggingLotView,
  type TaggingQueueItem,
} from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { PackingSlipService } from './packing-slip.service';
import { Stage1PickupService } from './stage1-pickup.service';
import { Stage2TaggingService } from './stage2-tagging.service';
import { Stage3PackingService } from './stage3-packing.service';
import { Stage4DeliveryService } from './stage4-delivery.service';

/**
 * Counts controller (design API Design rows for `counts`). Thin by design — it
 * validates each submission with the shared `@bls/shared` Zod schema via
 * {@link ZodValidationPipe} and delegates all logic to the stage services.
 * Stage 4 is added to this controller in M4.
 *
 * Each route is gated to the appropriate worker role at the route-guard layer
 * (Req 2.3, 2.4, 2.5); the stage services re-check the capability + client scope
 * and Postgres RLS enforces tenant + client isolation.
 */
@Controller()
export class CountsController {
  constructor(
    private readonly stage1: Stage1PickupService,
    private readonly stage2: Stage2TaggingService,
    private readonly stage3: Stage3PackingService,
    private readonly stage4: Stage4DeliveryService,
    private readonly packingSlip: PackingSlipService,
  ) {}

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

  /** GET /tagger/queue — Tagger incoming queue of lots awaiting tagging (Req 9.1). */
  @Get('tagger/queue')
  @Roles('TAGGER')
  taggerQueue(
    @CurrentUser() principal: AuthPrincipal,
  ): Promise<TaggingQueueItem[]> {
    return this.stage2.queue(principal);
  }

  /** GET /lots/:id/tagging — Stage 1 expected vs Stage 2 actual view (Req 9.2). */
  @Get('lots/:id/tagging')
  @Roles('TAGGER')
  taggingView(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TaggingLotView> {
    return this.stage2.view(principal, id);
  }

  /** POST /lots/:id/stage2 — record a Stage 2 tagging count (Req 9.*). */
  @Post('lots/:id/stage2')
  @Roles('TAGGER')
  @HttpCode(201)
  stage2Tagging(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(stage2SubmissionSchema)) body: Stage2Submission,
  ): Promise<Stage2Result> {
    return this.stage2.submit(principal, id, body);
  }

  /** GET /packer/queue — Packer queue (status IRONED, Hotel-first — Req 10.1). */
  @Get('packer/queue')
  @Roles('PACKER')
  packerQueue(
    @CurrentUser() principal: AuthPrincipal,
  ): Promise<PackerQueueItem[]> {
    return this.stage3.queue(principal);
  }

  /** GET /lots/:id/packing — three-way reconciliation view (Req 10.2-10.6). */
  @Get('lots/:id/packing')
  @Roles('PACKER')
  packingView(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<PackingReconciliationView> {
    return this.stage3.view(principal, id);
  }

  /** POST /lots/:id/stage3 — record a Stage 3 packing count (Req 10.*). */
  @Post('lots/:id/stage3')
  @Roles('PACKER')
  @HttpCode(201)
  stage3Packing(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(stage3SubmissionSchema)) body: Stage3Submission,
  ): Promise<Stage3Result> {
    return this.stage3.submit(principal, id, body);
  }

  /** GET /lots/:id/packing-slip — generate the lot's packing slip (Req 10A.1). */
  @Get('lots/:id/packing-slip')
  @Roles('PACKER', 'ADMIN')
  packingSlipFor(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<PackingSlip> {
    return this.packingSlip.generate(principal, id);
  }

  /** GET /lots/:id/delivery — read-only Stage 3 reference view (Req 11.1). */
  @Get('lots/:id/delivery')
  @Roles('DELIVERY_BOY')
  deliveryView(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<DeliveryLotView> {
    return this.stage4.view(principal, id);
  }

  /** POST /lots/:id/stage4 — record a Stage 4 delivery count (Req 11.*). */
  @Post('lots/:id/stage4')
  @Roles('DELIVERY_BOY')
  @HttpCode(201)
  stage4Delivery(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(stage4SubmissionSchema)) body: Stage4Submission,
  ): Promise<Stage4Result> {
    return this.stage4.submit(principal, id, body);
  }

  /** GET /lots/:id/pending — list pending Missing/Deferred items (Req 11.6). */
  @Get('lots/:id/pending')
  @Roles('ADMIN', 'DELIVERY_BOY')
  pendingItems(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<PendingItemSummary[]> {
    return this.stage4.listPending(principal, id);
  }

  /** POST /lots/:id/pending/:pendingId/resolve — resolve a pending item (Req 11.7). */
  @Post('lots/:id/pending/:pendingId/resolve')
  @Roles('ADMIN', 'DELIVERY_BOY')
  @HttpCode(200)
  resolvePending(
    @CurrentUser() principal: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('pendingId', new ParseUUIDPipe()) pendingId: string,
  ): Promise<ResolvePendingResult> {
    return this.stage4.resolvePending(principal, id, pendingId);
  }
}
