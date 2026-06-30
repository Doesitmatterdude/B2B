import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  rateCardSchema,
  upsertRateCardsSchema,
  type RateCard,
  type UpsertRateCards,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';

/**
 * Rate card persistence service (Requirement 23).
 *
 * SCOPE BOUNDARY — billing/invoicing is OUT OF SCOPE for this build (Req 23.1).
 * This service ONLY persists per-client rate-card pricing rows "for future use"
 * (Req 23.2); it deliberately performs NO invoice generation, no totalling, and
 * no billing side effects. It is purely CRUD storage of `RateCard` rows.
 *
 * Conventions mirror the other M1 admin modules (bags, item-catalog): the
 * controller is a thin HTTP adapter, all logic lives here, and every data access
 * is wrapped in `ContextService.runInContext` so role-aware Postgres RLS scopes
 * rows to the request's Operator Tenant. Enforcement layering:
 *  - the route guard gates `@Roles('ADMIN')` on every endpoint (Req 2.6),
 *  - this service re-checks the `SETTINGS_MANAGE` capability via {@link RbacService},
 *  - Postgres RLS scopes `RateCard`/`Client` rows to the tenant.
 *
 * Money is stored as `BigInt` paise in the DB and serialized to callers as a
 * safe-integer number of paise (per the `@bls/shared` money helpers).
 */
@Injectable()
export class RateCardsService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
  ) {}

  /**
   * Upsert (replace) one or more per-client rate cards (Req 23.2). Each entry is
   * keyed by `itemTypeId` within the client: an existing non-deleted rate card
   * for that item type is updated in place, otherwise a new row is created. This
   * stores pricing only — NO invoice is generated (Req 23.1).
   */
  async upsert(
    principal: AuthPrincipal | undefined,
    clientId: string,
    input: UpsertRateCards,
  ): Promise<RateCard[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'SETTINGS_MANAGE');

    const data = upsertRateCardsSchema.parse(input);

    return this.context.runInContext(ctx, async (tx) => {
      const client = await tx.client.findUnique({
        where: { id: clientId },
        select: { id: true },
      });
      if (!client) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target client does not exist in the authorized scope.',
        });
      }

      const results: RateCard[] = [];
      for (const entry of data.rateCards) {
        // Upsert by (clientId, itemTypeId): update the latest existing rate card
        // for the item type if present, else create one. RateCard has no DB-level
        // composite unique, so the upsert is performed explicitly inside this
        // tenant-scoped transaction.
        const existing = await tx.rateCard.findFirst({
          where: { clientId, itemTypeId: entry.itemTypeId },
          select: { id: true },
        });

        const row = existing
          ? await tx.rateCard.update({
              where: { id: existing.id },
              data: { pricePaise: BigInt(entry.pricePaise) },
              select: { id: true, clientId: true, itemTypeId: true, pricePaise: true },
            })
          : await tx.rateCard.create({
              data: {
                id: randomUUID(),
                tenantId: ctx.tenantId,
                clientId,
                itemTypeId: entry.itemTypeId,
                pricePaise: BigInt(entry.pricePaise),
              },
              select: { id: true, clientId: true, itemTypeId: true, pricePaise: true },
            });

        results.push(this.toRateCard(row));
      }
      return results;
    });
  }

  /**
   * List the persisted rate cards for a client (Req 23.2). Ordered by item type
   * for stable presentation; soft-deleted rows are excluded by the Prisma read
   * middleware. Read-only — no invoicing.
   */
  async list(
    principal: AuthPrincipal | undefined,
    clientId: string,
  ): Promise<RateCard[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'SETTINGS_MANAGE');

    return this.context.runInContext(ctx, async (tx) => {
      const client = await tx.client.findUnique({
        where: { id: clientId },
        select: { id: true },
      });
      if (!client) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target client does not exist in the authorized scope.',
        });
      }

      const rows = await tx.rateCard.findMany({
        where: { clientId },
        orderBy: { itemTypeId: 'asc' },
        select: { id: true, clientId: true, itemTypeId: true, pricePaise: true },
      });
      return rows.map((row) => this.toRateCard(row));
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /**
   * Convert a persisted row (with `BigInt` paise) into the wire {@link RateCard}
   * shape, serializing `pricePaise` as a safe-integer number per the money
   * helpers. Validated through the shared schema so the contract cannot drift.
   */
  private toRateCard(row: {
    id: string;
    clientId: string;
    itemTypeId: string;
    pricePaise: bigint;
  }): RateCard {
    return rateCardSchema.parse({
      id: row.id,
      clientId: row.clientId,
      itemTypeId: row.itemTypeId,
      pricePaise: Number(row.pricePaise),
    });
  }
}
