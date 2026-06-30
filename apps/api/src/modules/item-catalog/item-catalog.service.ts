import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  createItemTypeSchema,
  itemTypeSchema,
  type CreateItemType,
  type ItemType,
  type ItemTypeQuery,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import type { RequestContext } from '../tenancy/request-context';
import { TenancyService } from '../tenancy/tenancy.service';

/**
 * Item_Type_Catalog service (Requirement 6). Holds all catalog logic — the
 * controller is a thin HTTP adapter (design "Auth & RBAC" / module conventions:
 * controllers thin, services hold logic, data access wrapped in
 * `ContextService.runInContext`).
 *
 * Enforcement layering (design "Request Lifecycle and Layering"):
 *  - the route guard gates `@Roles('ADMIN')` for mutating endpoints,
 *  - this service re-checks the action at the service layer via {@link RbacService}
 *    (the catalog is maintained in Settings, so it reduces to `SETTINGS_MANAGE`),
 *  - Postgres RLS scopes `ItemTypeCatalog` rows to the request's Operator Tenant
 *    (the table is tenant-scoped; see prisma/rls/002_policies.sql).
 */
@Injectable()
export class ItemCatalogService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
  ) {}

  /**
   * Add an Item_Type to the catalog (Req 6.1). Admin-only at both the route and
   * service layers; the new type is created `isActive` so it is immediately
   * selectable as an Item_Column. RLS stamps/forces the tenant scope.
   */
  async create(
    principal: AuthPrincipal | undefined,
    input: CreateItemType,
  ): Promise<ItemType> {
    const ctx = this.tenancy.resolveContext(principal);
    // Service-layer RBAC (Req 2.1): catalog management is a Settings capability.
    this.rbac.assertCan(ctx.role, 'SETTINGS_MANAGE');

    const data = createItemTypeSchema.parse(input);
    const row = await this.context.runInContext(ctx, (tx) =>
      tx.itemTypeCatalog.create({
        data: { tenantId: ctx.tenantId, name: data.name, isActive: data.isActive },
        select: { id: true, name: true, isActive: true },
      }),
    );
    return itemTypeSchema.parse(row);
  }

  /**
   * List the catalog (Req 6.1), optionally filtered by active state. Ordered by
   * name for stable presentation. Tenant-scoped by RLS; soft-deleted rows are
   * excluded by the Prisma read middleware (Req 3.6).
   */
  async list(
    principal: AuthPrincipal | undefined,
    query?: ItemTypeQuery,
  ): Promise<ItemType[]> {
    const ctx = this.tenancy.resolveContext(principal);
    const rows = await this.context.runInContext(ctx, (tx) =>
      tx.itemTypeCatalog.findMany({
        where: query?.active === undefined ? {} : { isActive: query.active },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, isActive: true },
      }),
    );
    return rows.map((row) => itemTypeSchema.parse(row));
  }

  /**
   * Assert every id in `itemTypeIds` is a selectable catalog entry for the
   * request's tenant, opening its own tenant-scoped transaction. Used when an
   * Admin configures a Client's Item_Columns (Req 6.2) from outside an existing
   * transaction.
   */
  async assertSelectableItemTypes(
    ctx: RequestContext,
    itemTypeIds: string[],
  ): Promise<void> {
    await this.context.runInContext(ctx, (tx) =>
      this.assertItemTypesInCatalog(tx, itemTypeIds),
    );
  }

  /**
   * Restrict selectable Item_Types for client columns to catalog entries
   * (Req 6.2): reject the operation if any requested id is absent from (or
   * inactive in) the catalog, identifying the offending ids. Accepts a
   * transaction client so the future clients module (task 8.2) can reuse this
   * check inside the same transaction that writes the `ClientItemColumn` rows.
   */
  async assertItemTypesInCatalog(
    tx: Prisma.TransactionClient,
    itemTypeIds: string[],
  ): Promise<void> {
    const unique = [...new Set(itemTypeIds)];
    if (unique.length === 0) return;

    const found = await tx.itemTypeCatalog.findMany({
      where: { id: { in: unique }, isActive: true },
      select: { id: true },
    });
    const foundIds = new Set(found.map((row) => row.id));
    const missing = unique.filter((id) => !foundIds.has(id));

    if (missing.length > 0) {
      throw new AppException('VALIDATION_FAILED', {
        detail: 'One or more selected item types are not in the catalog.',
        errors: {
          itemTypeIds: missing.map(
            (id) => `Item type ${id} is not present in the catalog`,
          ),
        },
      });
    }
  }
}
