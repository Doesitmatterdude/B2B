import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  countLineSchema,
  isValidStage1Quantity,
  stage1ResultSchema,
  stage1SubmissionSchema,
  type Stage1Result,
  type Stage1Submission,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { CountEntriesService } from './count-entries.service';

/** Prisma error code raised on a unique-constraint violation. */
const PRISMA_UNIQUE_VIOLATION = 'P2002';

/**
 * Relaxed submission schema used at the SERVICE boundary so the range rule is
 * enforced HERE (with per-field identification, Req 8.8) rather than swallowed
 * by the structural schema's `max`. Structure is still validated; only the
 * per-item quantity cap is deferred to {@link Stage1PickupService} so it can
 * flag the offending field and retain the others.
 */
const relaxedStage1SubmissionSchema = stage1SubmissionSchema.extend({
  lines: z
    .array(countLineSchema.extend({ quantity: z.number() }))
    .min(1),
});

/** Lot shape (with per-item roll-up) selected to build a {@link Stage1Result}. */
const LOT_RESULT_SELECT = {
  id: true,
  clientId: true,
  status: true,
  version: true,
  stage1At: true,
  items: {
    select: { itemTypeId: true, bagId: true, stage1Count: true },
  },
} satisfies Prisma.LotSelect;

type LotResultRow = Prisma.LotGetPayload<{ select: typeof LOT_RESULT_SELECT }>;

/**
 * Stage 1 pickup service (Requirement 8, 12.6). Creates a Lot in `COLLECTED`
 * from a Delivery_Boy's pickup count, persisting the per-item counts as
 * normalized `CountEntry` rows (via {@link CountEntriesService}) rolled up onto
 * `LotItem.stage1Count`.
 *
 * Enforcement layering (design "Request Lifecycle and Layering"):
 *  - the route guard gates `@Roles('DELIVERY_BOY')` (Req 2.3),
 *  - this service re-checks `STAGE_1_COUNT` via {@link RbacService} and the
 *    client scope via {@link TenancyService},
 *  - Postgres RLS scopes every write to the request's tenant + client.
 *
 * Behaviour (Req 8): a client digital signature is REQUIRED (`SIGNATURE_REQUIRED`
 * with counts retained — 8.4); GPS lat/lng + a UTC timestamp are captured (8.3);
 * one count per configured Item_Column, per-bag for Hostel/PG active bags (8.1,
 * 8.7); per-item counts must be integers 0..9,999 (`VALIDATION_FAILED`, invalid
 * field flagged, others retained — 8.8); counts against an INACTIVE bag are
 * rejected (`BAG_INACTIVE` — 7.7); the Lot is created `COLLECTED` with `stage1At`
 * set (8.5); and submissions dedupe by `(tenantId, idempotencyKey)` so a replay
 * returns the existing lot (8.9, 16.3).
 */
@Injectable()
export class Stage1PickupService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
    private readonly countEntries: CountEntriesService,
  ) {}

  /** Submit a Stage 1 pickup count, creating (or replaying) a Lot. */
  async submit(
    principal: AuthPrincipal | undefined,
    input: Stage1Submission,
  ): Promise<Stage1Result> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'STAGE_1_COUNT');
    // principal is non-null here (resolveContext throws otherwise).
    const userId = (principal as AuthPrincipal).userId;

    const data = relaxedStage1SubmissionSchema.parse(input);

    // Req 8.4: a client digital signature is mandatory; reject WITHOUT discarding
    // the entered counts (the client retains its payload to re-submit).
    if (!data.signatureMediaId) {
      throw new AppException('SIGNATURE_REQUIRED', {
        detail: 'A client digital signature is required to submit a pickup count.',
        errors: { signatureMediaId: ['A client digital signature is required'] },
      });
    }

    // Req 8.8: per-item counts must be integers in 0..9,999; flag the offending
    // field(s) and retain the rest by rejecting the whole submission unpersisted.
    this.assertValidQuantities(data.lines);

    // Service-layer client-scope ownership guard (Req 3.5) before any write.
    this.tenancy.assertClientInScope(ctx, data.clientId);

    const recordedAt = new Date(data.recordedAt);

    return this.context.runInContext(ctx, async (tx) => {
      // Req 8.9 / 16.3: idempotent create — a replay returns the existing lot.
      const existing = await tx.lot.findUnique({
        where: {
          tenantId_idempotencyKey: {
            tenantId: ctx.tenantId,
            idempotencyKey: data.idempotencyKey,
          },
        },
        select: LOT_RESULT_SELECT,
      });
      if (existing) return this.toResult(existing, true);

      const client = await tx.client.findUnique({
        where: { id: data.clientId },
        select: { id: true },
      });
      if (!client) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target client does not exist in the authorized scope.',
        });
      }

      await this.assertBagsRecordable(tx, data);

      // Create the Lot (COLLECTED, stage1At set — Req 8.5).
      let lotId: string;
      try {
        const lot = await tx.lot.create({
          data: {
            id: randomUUID(),
            tenantId: ctx.tenantId,
            clientId: data.clientId,
            status: 'COLLECTED',
            idempotencyKey: data.idempotencyKey,
            version: 0,
            stage1At: recordedAt,
          },
          select: { id: true },
        });
        lotId = lot.id;
      } catch (err) {
        // A concurrent submission with the same key raced us: treat as a replay.
        if (this.isUniqueViolation(err)) {
          const replay = await tx.lot.findUnique({
            where: {
              tenantId_idempotencyKey: {
                tenantId: ctx.tenantId,
                idempotencyKey: data.idempotencyKey,
              },
            },
            select: LOT_RESULT_SELECT,
          });
          if (replay) return this.toResult(replay, true);
        }
        throw err;
      }

      // Create one LotItem per submitted line (per Item_Column, per bag) and
      // record the Stage 1 quantities as normalized CountEntry rows + roll-up.
      const entries = [];
      for (let i = 0; i < data.lines.length; i += 1) {
        const line = data.lines[i];
        const lotItem = await tx.lotItem.create({
          data: {
            id: randomUUID(),
            tenantId: ctx.tenantId,
            clientId: data.clientId,
            lotId,
            bagId: line.bagId ?? null,
            itemTypeId: line.itemTypeId,
            stage1Count: 0,
            version: 0,
          },
          select: { id: true },
        });
        entries.push({
          lotItemId: lotItem.id,
          quantity: line.quantity,
          idempotencyKey: `${data.idempotencyKey}:s1:${i}`,
        });
      }

      await this.countEntries.recordStage(tx, {
        tenantId: ctx.tenantId,
        clientId: data.clientId,
        stage: 'STAGE_1',
        recordedByUserId: userId,
        recordedAt,
        entries,
      });

      // Persist the client digital signature with the captured GPS (Req 8.3, 8.4).
      await tx.signature.create({
        data: {
          tenantId: ctx.tenantId,
          clientId: data.clientId,
          lotId,
          stage: 'STAGE_1',
          mediaFileId: data.signatureMediaId as string,
          gpsLat: data.gps.lat,
          gpsLng: data.gps.lng,
        },
      });

      const created = await tx.lot.findUnique({
        where: { id: lotId },
        select: LOT_RESULT_SELECT,
      });
      // created is non-null (just inserted in this tx).
      return this.toResult(created as LotResultRow, false);
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /** Reject any per-item count that is not an integer in 0..9,999 (Req 8.8). */
  private assertValidQuantities(
    lines: { quantity: number }[],
  ): void {
    const errors: Record<string, string[]> = {};
    lines.forEach((line, i) => {
      if (!isValidStage1Quantity(line.quantity)) {
        errors[`lines.${i}.quantity`] = [
          'Per-item count must be an integer between 0 and 9,999',
        ];
      }
    });
    if (Object.keys(errors).length > 0) {
      throw new AppException('VALIDATION_FAILED', {
        detail: 'One or more per-item counts are outside the allowed range.',
        errors,
      });
    }
  }

  /**
   * Validate every bag referenced by a line: it must belong to the target client
   * and be ACTIVE. A count against an INACTIVE bag is rejected with `BAG_INACTIVE`
   * (Req 7.7); a bag outside the client scope is rejected with `CROSS_SCOPE`.
   */
  private async assertBagsRecordable(
    tx: Prisma.TransactionClient,
    data: { clientId: string; lines: { bagId?: string | null }[] },
  ): Promise<void> {
    const bagIds = [
      ...new Set(
        data.lines
          .map((l) => l.bagId)
          .filter((b): b is string => typeof b === 'string'),
      ),
    ];
    if (bagIds.length === 0) return;

    const bags = await tx.clientBag.findMany({
      where: { id: { in: bagIds } },
      select: { id: true, clientId: true, status: true },
    });
    const byId = new Map(bags.map((b) => [b.id, b]));

    for (const bagId of bagIds) {
      const bag = byId.get(bagId);
      if (!bag || bag.clientId !== data.clientId) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'A referenced bag does not belong to the target client.',
        });
      }
      if (bag.status === 'INACTIVE') {
        throw new AppException('BAG_INACTIVE', {
          detail: 'Counts cannot be recorded against an inactive bag.',
          errors: { bagId: [`Bag ${bagId} is inactive`] },
        });
      }
    }
  }

  /** Build the API result from a selected lot row (with per-item roll-up). */
  private toResult(lot: LotResultRow, deduped: boolean): Stage1Result {
    const items = lot.items.map((item) => ({
      itemTypeId: item.itemTypeId,
      bagId: item.bagId ?? null,
      stage1Count: item.stage1Count ?? 0,
    }));
    const grandTotal = items.reduce((sum, item) => sum + item.stage1Count, 0);
    return stage1ResultSchema.parse({
      lotId: lot.id,
      clientId: lot.clientId,
      status: lot.status,
      version: lot.version,
      stage1At: lot.stage1At ? lot.stage1At.toISOString() : null,
      grandTotal,
      items,
      deduped,
    });
  }

  /** Is `err` a Prisma unique-constraint violation (P2002)? */
  private isUniqueViolation(err: unknown): boolean {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      return err.code === PRISMA_UNIQUE_VIOLATION;
    }
    return (
      typeof err === 'object' &&
      err !== null &&
      (err as { code?: string }).code === PRISMA_UNIQUE_VIOLATION
    );
  }
}
