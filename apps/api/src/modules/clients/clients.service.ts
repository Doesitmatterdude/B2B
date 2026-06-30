import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ClientScheduleKind,
  clientSchema,
  createClientSchema,
  type Client,
  type ClientRosterQuery,
  type CreateClient,
  type SetItemColumns,
  type SetSchedule,
} from '@bls/shared';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { ItemCatalogService } from '../item-catalog/item-catalog.service';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';

/** Fields selected when returning a {@link Client} to callers. */
const CLIENT_SELECT = {
  id: true,
  clientId: true,
  name: true,
  clientType: true,
  address: true,
  contactPhone: true,
  isActive: true,
  fastTat: true,
} as const;

/**
 * Client management service (Requirement 4). Holds all client logic — the
 * controller is a thin HTTP adapter (design module conventions: controllers
 * thin, services hold logic, data access wrapped in
 * `ContextService.runInContext`).
 *
 * Enforcement layering (design "Request Lifecycle and Layering"):
 *  - the route guard gates `@Roles('ADMIN')` on every endpoint,
 *  - this service re-checks the `CLIENT_MANAGE` capability via {@link RbacService}
 *    at the service layer (Req 2.1, 2.6),
 *  - Postgres RLS scopes `Client`/`ClientSchedule`/`ClientItemColumn` rows to the
 *    request's Operator Tenant (Admin policy is tenant-only — design RLS).
 *
 * Data-model note (design "Data Model"): a `Client` row sets `clientId` equal to
 * its own `id` (self Client Scope) so worker client-scoping RLS references it
 * consistently; {@link create} generates one UUID and stamps both columns.
 */
@Injectable()
export class ClientsService {
  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
    private readonly catalog: ItemCatalogService,
  ) {}

  /**
   * Create a Client from the add-client wizard (Req 4.1). Admin-only at both the
   * route and service layers. The generated UUID is used for BOTH `id` and
   * `clientId` so the Client's Client Scope is its own id (design Data Model).
   * Fast-TAT is permitted only for Hotel clients (Req 4.5).
   */
  async create(
    principal: AuthPrincipal | undefined,
    input: CreateClient,
  ): Promise<Client> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'CLIENT_MANAGE');

    const data = createClientSchema.parse(input);
    this.assertFastTatAllowed(data.clientType, data.fastTat);

    // Self Client Scope: clientId == id (design Data Model). Generate once so
    // both columns are stamped consistently.
    const id = randomUUID();
    const row = await this.context.runInContext(ctx, (tx) =>
      tx.client.create({
        data: {
          id,
          clientId: id,
          tenantId: ctx.tenantId,
          name: data.name,
          clientType: data.clientType,
          address: data.address ?? null,
          contactPhone: data.contactPhone ?? null,
          fastTat: data.fastTat,
        },
        select: CLIENT_SELECT,
      }),
    );
    return clientSchema.parse(row);
  }

  /**
   * Present the client roster (Req 4.2): a list supporting search by name (`q`)
   * and filtering by Client_Type (`type`) and active status (`active`).
   * Tenant-scoped by RLS; soft-deleted rows excluded by the read middleware.
   */
  async list(
    principal: AuthPrincipal | undefined,
    query?: ClientRosterQuery,
  ): Promise<Client[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'CLIENT_MANAGE');

    const where: Prisma.ClientWhereInput = {};
    if (query?.type !== undefined) where.clientType = query.type;
    if (query?.active !== undefined) where.isActive = query.active;
    if (query?.q) where.name = { contains: query.q, mode: 'insensitive' };

    const rows = await this.context.runInContext(ctx, (tx) =>
      tx.client.findMany({
        where,
        orderBy: { name: 'asc' },
        select: CLIENT_SELECT,
      }),
    );
    return rows.map((row) => clientSchema.parse(row));
  }

  /**
   * Configure a Client's per-client Item_Columns (Req 4.3, 6.2): store the
   * selected catalog item types as ordered count columns. Selection is
   * restricted to catalog entries by reusing {@link ItemCatalogService} inside
   * the same transaction that rewrites the column set, so the membership check
   * and the write commit atomically. The submitted order defines `position`.
   */
  async setItemColumns(
    principal: AuthPrincipal | undefined,
    clientId: string,
    input: SetItemColumns,
  ): Promise<{ itemTypeId: string; position: number }[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'CLIENT_MANAGE');

    // De-duplicate while preserving submitted order (defines column position).
    const orderedIds = [...new Set(input.itemTypeIds)];

    return this.context.runInContext(ctx, async (tx) => {
      await this.assertClientExists(tx, clientId);
      // Req 6.2: restrict selectable item types to (active) catalog entries.
      await this.catalog.assertItemTypesInCatalog(tx, orderedIds);

      // Replace the existing column set with the new ordered selection.
      await tx.clientItemColumn.deleteMany({ where: { clientId } });
      await tx.clientItemColumn.createMany({
        data: orderedIds.map((itemTypeId, position) => ({
          tenantId: ctx.tenantId,
          clientId,
          itemTypeId,
          position,
        })),
      });

      const rows = await tx.clientItemColumn.findMany({
        where: { clientId },
        orderBy: { position: 'asc' },
        select: { itemTypeId: true, position: true },
      });
      return rows;
    });
  }

  /**
   * Assign the Client's recurring schedule (Req 4.4): EXACTLY two distinct
   * weekdays. By convention the first weekday becomes the recurring PICKUP day
   * and the second the recurring DELIVERY day. Anything other than two distinct
   * valid weekdays is rejected with `VALIDATION_FAILED`; existing rows are
   * replaced so the assignment is idempotent.
   */
  async setSchedule(
    principal: AuthPrincipal | undefined,
    clientId: string,
    input: SetSchedule,
  ): Promise<{ weekday: number; kind: ClientScheduleKind }[]> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'CLIENT_MANAGE');

    const weekdays = input?.weekdays ?? [];
    this.assertExactlyTwoWeekdays(weekdays);

    const [pickupDay, deliveryDay] = weekdays;
    return this.context.runInContext(ctx, async (tx) => {
      await this.assertClientExists(tx, clientId);

      await tx.clientSchedule.deleteMany({ where: { clientId } });
      await tx.clientSchedule.createMany({
        data: [
          { tenantId: ctx.tenantId, clientId, weekday: pickupDay, kind: 'PICKUP' },
          {
            tenantId: ctx.tenantId,
            clientId,
            weekday: deliveryDay,
            kind: 'DELIVERY',
          },
        ],
      });

      const rows = await tx.clientSchedule.findMany({
        where: { clientId },
        orderBy: { kind: 'asc' },
        select: { weekday: true, kind: true },
      });
      return rows.map((row) => ({
        weekday: row.weekday,
        kind: ClientScheduleKind.parse(row.kind),
      }));
    });
  }

  /**
   * Deactivate a Client (Req 4.6): flip the soft `isActive` state to false so
   * the Client is excluded from new schedule generation while ALL historical
   * records (lots, schedules, item config) are retained. This is a soft state
   * change — NOT a hard delete (no `deletedAt`), so history is preserved.
   */
  async deactivate(
    principal: AuthPrincipal | undefined,
    clientId: string,
  ): Promise<Client> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'CLIENT_MANAGE');

    return this.context.runInContext(ctx, async (tx) => {
      await this.assertClientExists(tx, clientId);
      const row = await tx.client.update({
        where: { id: clientId },
        data: { isActive: false },
        select: CLIENT_SELECT,
      });
      return clientSchema.parse(row);
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /** Fast-TAT may be enabled only for Hotel clients (Req 4.5). */
  private assertFastTatAllowed(clientType: string, fastTat: boolean): void {
    if (fastTat && clientType !== 'HOTEL') {
      throw new AppException('VALIDATION_FAILED', {
        detail: 'Fast turnaround can be enabled only for Hotel clients.',
        errors: {
          fastTat: ['Fast turnaround is allowed only for Client_Type HOTEL'],
        },
      });
    }
  }

  /** Enforce exactly two distinct valid weekdays (Req 4.4). */
  private assertExactlyTwoWeekdays(weekdays: number[]): void {
    const valid =
      weekdays.length === 2 &&
      weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) &&
      new Set(weekdays).size === 2;
    if (!valid) {
      throw new AppException('VALIDATION_FAILED', {
        detail: 'A client schedule must have exactly two distinct weekdays.',
        errors: {
          weekdays: ['Exactly two distinct weekdays (0-6) are required'],
        },
      });
    }
  }

  /**
   * Assert the target Client exists within the request's tenant scope, throwing
   * `CROSS_SCOPE` (403) otherwise. RLS already prevents touching out-of-scope
   * rows; this surfaces a clear error before a dependent write is attempted.
   */
  private async assertClientExists(
    tx: Prisma.TransactionClient,
    clientId: string,
  ): Promise<void> {
    const found = await tx.client.findUnique({
      where: { id: clientId },
      select: { id: true },
    });
    if (!found) {
      throw new AppException('CROSS_SCOPE', {
        detail: 'Target client does not exist in the authorized scope.',
      });
    }
  }
}
