import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import type { RequestContext } from '../tenancy/request-context';
import { TenancyService } from '../tenancy/tenancy.service';
import { ItemCatalogService } from './item-catalog.service';

/**
 * Unit tests for the Item_Type_Catalog service (task 7.2*).
 *
 * Validates the two behaviours called out by the task:
 *  - catalog add makes an item selectable (Req 6.1)
 *  - client item-column config rejects non-catalog item types (Req 6.2)
 *
 * The catalog logic (RBAC layering + catalog-membership restriction) is the real
 * production code; only the persistence boundary is replaced by a deterministic
 * in-memory store, mirroring the project's existing auth-fakes approach. The
 * real {@link TenancyService} and {@link RbacService} are used unmodified.
 */

interface CatalogRow {
  id: string;
  tenantId: string;
  name: string;
  isActive: boolean;
  deletedAt: Date | null;
}

/**
 * A minimal in-memory stand-in for the slice of the Prisma transaction client
 * the catalog service uses (`itemTypeCatalog.create` / `.findMany`). It honours
 * the tenant filter that RLS would otherwise enforce, plus the `isActive` /
 * `id.in` predicates and the soft-delete exclusion the real read middleware adds.
 */
class InMemoryCatalogDb {
  readonly rows: CatalogRow[] = [];

  /** Build a fake {@link ContextService} bound to the active tenant context. */
  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  private txForTenant(tenantId: string): Prisma.TransactionClient {
    const db = this;
    const itemTypeCatalog = {
      async create(args: {
        data: { tenantId: string; name: string; isActive: boolean };
        select?: unknown;
      }) {
        const row: CatalogRow = {
          id: randomUUID(),
          tenantId: args.data.tenantId,
          name: args.data.name,
          isActive: args.data.isActive,
          deletedAt: null,
        };
        db.rows.push(row);
        return { id: row.id, name: row.name, isActive: row.isActive };
      },
      async findMany(args?: {
        where?: { isActive?: boolean; id?: { in: string[] } };
      }) {
        const where = args?.where ?? {};
        return db.rows
          .filter((row) => row.tenantId === tenantId && row.deletedAt === null)
          .filter((row) =>
            where.isActive === undefined ? true : row.isActive === where.isActive,
          )
          .filter((row) => (where.id ? where.id.in.includes(row.id) : true))
          .map((row) => ({ id: row.id, name: row.name, isActive: row.isActive }));
      },
    };
    return { itemTypeCatalog } as unknown as Prisma.TransactionClient;
  }
}

const TENANT_ID = randomUUID();

function adminPrincipal(): AuthPrincipal {
  return { userId: randomUUID(), tenantId: TENANT_ID, role: 'ADMIN', clientScope: [] };
}

function adminContext(): RequestContext {
  return { tenantId: TENANT_ID, role: 'ADMIN', clientScope: [] };
}

function buildService(): { service: ItemCatalogService; db: InMemoryCatalogDb } {
  const db = new InMemoryCatalogDb();
  const service = new ItemCatalogService(
    db.asContextService(),
    new TenancyService(),
    new RbacService(),
  );
  return { service, db };
}

describe('ItemCatalogService', () => {
  describe('catalog add makes an item selectable (Req 6.1)', () => {
    it('creates an active catalog entry that then appears in the listing', async () => {
      const { service } = buildService();

      const created = await service.create(adminPrincipal(), { name: 'Bedsheet', isActive: true });
      expect(created.name).toBe('Bedsheet');
      expect(created.isActive).toBe(true);

      const listed = await service.list(adminPrincipal());
      expect(listed.map((t) => t.id)).toContain(created.id);
    });

    it('accepts the freshly added type as a selectable Item_Column', async () => {
      const { service } = buildService();

      const created = await service.create(adminPrincipal(), { name: 'Towel', isActive: true });

      // Req 6.2 selectability check must succeed for a catalog entry.
      await expect(
        service.assertSelectableItemTypes(adminContext(), [created.id]),
      ).resolves.toBeUndefined();
    });

    it('denies catalog creation for a non-admin role at the service layer (Req 2.6)', async () => {
      const { service } = buildService();
      const worker: AuthPrincipal = {
        userId: randomUUID(),
        tenantId: TENANT_ID,
        role: 'DELIVERY_BOY',
        clientScope: [randomUUID()],
      };

      await expect(
        service.create(worker, { name: 'Pillowcase', isActive: true }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
    });
  });

  describe('client item-column config rejects non-catalog item types (Req 6.2)', () => {
    it('rejects an item type id that is not present in the catalog', async () => {
      const { service } = buildService();
      const notInCatalog = randomUUID();

      await expect(
        service.assertSelectableItemTypes(adminContext(), [notInCatalog]),
      ).rejects.toBeInstanceOf(AppException);
      await expect(
        service.assertSelectableItemTypes(adminContext(), [notInCatalog]),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    });

    it('rejects the whole selection when any id is outside the catalog, flagging the offender', async () => {
      const { service } = buildService();
      const inCatalog = await service.create(adminPrincipal(), { name: 'Curtain', isActive: true });
      const bogus = randomUUID();

      await expect(
        service.assertSelectableItemTypes(adminContext(), [inCatalog.id, bogus]),
      ).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        errors: { itemTypeIds: [expect.stringContaining(bogus)] },
      });
    });

    it('does not treat an inactive catalog entry as selectable', async () => {
      const { service } = buildService();
      const inactive = await service.create(adminPrincipal(), { name: 'Blanket', isActive: false });

      await expect(
        service.assertSelectableItemTypes(adminContext(), [inactive.id]),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    });

    it('accepts an empty selection as a no-op', async () => {
      const { service } = buildService();
      await expect(
        service.assertSelectableItemTypes(adminContext(), []),
      ).resolves.toBeUndefined();
    });
  });
});
