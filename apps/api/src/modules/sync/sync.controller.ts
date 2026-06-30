import { Body, Controller, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { syncEntrySchema, type SyncEntry, type SyncResult } from '@bls/shared';
import { CurrentUser, Roles } from '../../common/decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { SyncService } from './sync.service';

/**
 * Sync controller (design API Design — offline batch sync endpoint, Req 16).
 * Thin: it validates the synchronized entry with the shared `@bls/shared` Zod
 * schema and delegates to {@link SyncService}.
 *
 * `@Roles('DELIVERY_BOY')` gates the endpoint to the offline field role at the
 * route layer; the service re-checks authority + client scope and Postgres RLS
 * enforces tenant + client isolation.
 *
 * The HTTP status reflects the outcome (design Offline Sync sequence): a first
 * apply of a create returns `201 Created`; an idempotent replay or a versioned
 * update returns `200 OK`. Conflicts surface as `409` via the exception filter
 * (`SYNC_VERSION_CONFLICT` / `SYNC_CONFLICT`).
 */
@Controller()
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  /** POST /sync — apply one synchronized offline entry (Req 16.3-16.8). */
  @Post('sync')
  @Roles('DELIVERY_BOY')
  async syncEntry(
    @CurrentUser() principal: AuthPrincipal,
    @Body(new ZodValidationPipe(syncEntrySchema)) body: SyncEntry,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SyncResult> {
    const { result, created } = await this.sync.apply(principal, body);
    res.status(created ? 201 : 200);
    return result;
  }
}
