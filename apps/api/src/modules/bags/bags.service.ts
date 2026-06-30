import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BAG_ELIGIBLE_CLIENT_TYPES,
  bagSchema,
  bagTotalsSchema,
  createBagSchema,
  type Bag,
  type BagTotals,
  type CreateBag,
  type UpdateBagStatus,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';

/** Fields selected when returning a {@link Bag} to callers. */
const BAG_SELECT = {
  id: true,
  clientId: true,
  label: true,
  description: true,
  tagNumber: true,
  status: true,
} as const;

/** Prisma error code raised on a unique-constraint violation. */
const PRISMA_UNIQUE_VIOLATION = 'P2002';

/**
 * Bag management service (Requirement 7). Holds all bag logic — the controller
 * is a thin HTTP adapter (design module conventions: controllers thin, services
 * hold logic, data access wrapped in `ContextService.runInContext`).
 *
 * Enforcement layering (design "Request Lifecycle and Layering"):
 *  - the route guard gates `@Roles('ADMIN')` on every endpoint (Req 2.6),
 *  - this service re-checks the `CLIENT_MANAGE` capability via {@link RbacService}
 *    at the service layer (Req 2.1, 2.6),
 *  - Postgres RLS scopes `ClientBag`/`Client`/`LotItem` rows to the request's
 *    Operator Tenant (Admin policy is tenant-only — design RLS).
 *
 * Bag eligibility (Req 7.1, 7.2): bags may be assigned ONLY to Hostel or PG
 * clients; assigning to any other Client_Type is rejected with `BAG_NOT_ALLOWED`
 * and the client is left unchanged. Tag numbers are GLOBALLY unique (Req 7.4):
 * the `ClientBag.tagNumber` unique index enforces this across all bags, and a
 * duplicate insert is surfaced as `TAG_NUMBER_DUPLICATE` with no existing bag
 * altered.
 */
@Injectable()
export class BagsService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
  ) {}

  /**
   * Assign (create) a Bag for a Client (Req 7.1, 7.2, 7.3, 7.4). Admin-only at
   * both the route and service layers. The bag is rejected with
   * `BAG_NOT_ALLOWED` (422) unless the Client's type is Hostel or PG, and with
   * `TAG_NUMBER_DUPLICATE` (409) if the tag number is already assigned to any
   * existing bag (global uniqueness) — in either case no bag is created and all
   * existing bags remain unchanged. Label/description/tag length bounds are
   * validated by the shared schema (1-100 / 0-500 / 1-50).
   */
  async assign(
    principal: AuthPrincipal | undefined,
    clientId: string,
    input: CreateBag,
  ): Promise<Bag> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'CLIENT_MANAGE');

    const data = createBagSchema.parse(input);

    return this.context.runInContext(ctx, async (tx) => {
      // Req 7.2: bags may be assigned only to Hostel/PG clients.
      const client = await tx.client.findUnique({
        where: { id: clientId },
        select: { id: true, clientType: true },
      });
      if (!client) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target client does not exist in the authorized scope.',
        });
      }
      if (!BAG_ELIGIBLE_CLIENT_TYPES.includes(client.clientType)) {
        throw new AppException('BAG_NOT_ALLOWED', {
          detail: 'Bags can be assigned only to Hostel or PG clients.',
        });
      }

      try {
        const row = await tx.clientBag.create({
          data: {
            id: randomUUID(),
            tenantId: ctx.tenantId,
            clientId,
            label: data.label,
            description: data.description ?? '',
            tagNumber: data.tagNumber,
            status: data.status,
          },
          select: BAG_SELECT,
        });
        return bagSchema.parse(row);
      } catch (err) {
        // Req 7.4: a duplicate tag number (global unique index) is rejected and
        // all existing bags remain unchanged.
        if (this.isUniqueViolation(err)) {
          throw new AppException('TAG_NUMBER_DUPLICATE', {
            detail: 'The bag tag number must be unique.',
            errors: { tagNumber: ['Tag number is already assigned to a bag'] },
          });
        }
        throw err;
      }
    });
  }

  /**
   * Activate or inactivate a Bag (Req 7.7). Setting a bag Inactive retains all
   * previously recorded counts (no data is removed); the rejection of NEW counts
   * against an inactive bag is surfaced where counts are recorded (M2) via
   * `BAG_INACTIVE`. Admin-only at both layers.
   */
  async setStatus(
    principal: AuthPrincipal | undefined,
    bagId: string,
    input: UpdateBagStatus,
  ): Promise<Bag> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'CLIENT_MANAGE');

    return this.context.runInContext(ctx, async (tx) => {
      const existing = await tx.clientBag.findUnique({
        where: { id: bagId },
        select: { id: true },
      });
      if (!existing) {
        throw new AppException('CROSS_SCOPE', {
          detail: 'Target bag does not exist in the authorized scope.',
        });
      }
      const row = await tx.clientBag.update({
        where: { id: bagId },
        data: { status: input.status },
        select: BAG_SELECT,
      });
      return bagSchema.parse(row);
    });
  }

  /**
   * Bag totals for a Client (Req 7.8): the per-bag total for each Active AND
   * Inactive bag, the per-client total across all bags, and an overall summary.
   *
   * Each per-bag total sums the per-item Stage 1 quantities (`LotItem.stage1Count`)
   * recorded against the bag identifier, grouped by `bagId`. Counts arrive in M2,
   * so a bag with no recorded counts yet contributes zero — the query is written
   * so it stays correct once counts exist. The per-client total always equals the
   * sum of the per-bag totals (design Property 18).
   */
  async bagTotals(
    principal: AuthPrincipal | undefined,
    clientId: string,
  ): Promise<BagTotals> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'CLIENT_MANAGE');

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

      // All bags for the client (Active AND Inactive), oldest first for stable
      // presentation; soft-deleted bags excluded by the read middleware.
      const bags = await tx.clientBag.findMany({
        where: { clientId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, label: true, tagNumber: true, status: true },
      });

      // Per-bag count totals, summing Stage 1 quantities grouped by bagId. Only
      // LotItems tied to a bag participate; standard-batch items (null bagId) are
      // not part of per-bag totals (Req 7.6).
      const lotItems = await tx.lotItem.findMany({
        where: { clientId, bagId: { not: null } },
        select: { bagId: true, stage1Count: true },
      });
      const totalByBag = new Map<string, number>();
      for (const item of lotItems) {
        if (!item.bagId) continue;
        totalByBag.set(
          item.bagId,
          (totalByBag.get(item.bagId) ?? 0) + (item.stage1Count ?? 0),
        );
      }

      const bagTotals = bags.map((bag) => ({
        bagId: bag.id,
        label: bag.label,
        tagNumber: bag.tagNumber,
        status: bag.status,
        total: totalByBag.get(bag.id) ?? 0,
      }));

      const perClientTotal = bagTotals.reduce((sum, b) => sum + b.total, 0);
      const activeBags = bags.filter((b) => b.status === 'ACTIVE').length;

      return bagTotalsSchema.parse({
        clientId,
        bags: bagTotals,
        perClientTotal,
        summary: {
          totalBags: bags.length,
          activeBags,
          inactiveBags: bags.length - activeBags,
          grandTotal: perClientTotal,
        },
      });
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /**
   * Is `err` a Prisma unique-constraint violation (P2002)? Recognises both the
   * real {@link Prisma.PrismaClientKnownRequestError} and any error carrying the
   * `P2002` code, so the global tag-number uniqueness mapping (Req 7.4) holds
   * regardless of how the violation surfaces.
   */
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
