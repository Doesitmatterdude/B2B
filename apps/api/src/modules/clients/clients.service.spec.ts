import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { AppException } from '../../common/errors/error-codes';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { ItemCatalogService } from '../item-catalog/item-catalog.service';
import { RbacService } from '../rbac/rbac.service';
import type { RequestContext } from '../tenancy/request-context';
import { TenancyService } from '../tenancy/tenancy.service';
import { ClientsService } from './clients.service';

/**
 * Unit tests for the Client management service (task 8.6*).
 *
 * Validates the constraints called out by the task:
 *  - reject a schedule that is not exactly two distinct weekdays (Req 4.4)
 *  - reject fast-TAT on a non-Hotel client (Req 4.5)
 *  - deactivation flips the soft active state while retaining history (Req 4.6)
 *
 * The client logic (RBAC layering, validation, self Client Scope) is the real
 * production code; only the persistence boundary is replaced by a deterministic
 * in-memory store (mirroring the item-catalog unit test). The real
 * {@link TenancyService} and {@link RbacService} are used unmodified.
 */

interface ClientRow {
  id: string;
  tenantId: string;
  clientId: string;
  name: string;
  clientType: string;
  address: string | null;
  contactPhone: string | null;
  isActive: boolean;
  fastTat: boolean;
  deletedAt: Date | null;
}

interface ScheduleRow {
  id: string;
  tenantId: string;
  clientId: string;
  weekday: number;
  kind: string;
  deletedAt: Date | null;
}

/** Minimal in-memory stand-in for the Prisma slice the clients service uses. */
class InMemoryDb {
  readonly clients: ClientRow[] = [];
  readonly schedules: ScheduleRow[] = [];

  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  private txForTenant(tenantId: string): Prisma.TransactionClient {
    const db = this;
    const client = {
      async create(args: { data: Record<string, unknown> }) {
        const d = args.data;
        const row: ClientRow = {
          id: d.id as string,
          tenantId: d.tenantId as string,
          clientId: d.clientId as string,
          name: d.name as string,
          clientType: d.clientType as string,
          address: (d.address as string) ?? null,
          contactPhone: (d.contactPhone as string) ?? null,
          isActive: true,
          fastTat: (d.fastTat as boolean) ?? false,
          deletedAt: null,
        };
        db.clients.push(row);
        return { ...row };
      },
      async findMany(args?: { where?: Record<string, unknown> }) {
        return db.clients
          .filter((r) => r.tenantId === tenantId && r.deletedAt === null)
          .filter((r) => matchClientWhere(r, args?.where))
          .map((r) => ({ ...r }));
      },
      async findUnique(args: { where: { id: string } }) {
        const row = db.clients.find(
          (r) => r.id === args.where.id && r.tenantId === tenantId && r.deletedAt === null,
        );
        return row ? { ...row } : null;
      },
      async update(args: { where: { id: string }; data: Record<string, unknown> }) {
        const row = db.clients.find(
          (r) => r.id === args.where.id && r.tenantId === tenantId,
        );
        if (!row) throw new Error('not found');
        Object.assign(row, args.data);
        return { ...row };
      },
    };
    const clientSchedule = {
      async deleteMany(args: { where: { clientId: string } }) {
        for (let i = db.schedules.length - 1; i >= 0; i -= 1) {
          if (db.schedules[i].clientId === args.where.clientId) db.schedules.splice(i, 1);
        }
        return { count: 0 };
      },
      async createMany(args: { data: Record<string, unknown>[] }) {
        for (const d of args.data) {
          db.schedules.push({
            id: randomUUID(),
            tenantId: d.tenantId as string,
            clientId: d.clientId as string,
            weekday: d.weekday as number,
            kind: d.kind as string,
            deletedAt: null,
          });
        }
        return { count: args.data.length };
      },
      async findMany(args: { where: { clientId: string } }) {
        return db.schedules
          .filter((r) => r.clientId === args.where.clientId)
          .map((r) => ({ weekday: r.weekday, kind: r.kind }));
      },
    };
    return { client, clientSchedule } as unknown as Prisma.TransactionClient;
  }
}

function matchClientWhere(row: ClientRow, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  if (where.clientType !== undefined && row.clientType !== where.clientType) return false;
  if (where.isActive !== undefined && row.isActive !== where.isActive) return false;
  const nameFilter = where.name as { contains?: string } | undefined;
  if (nameFilter?.contains) {
    return row.name.toLowerCase().includes(nameFilter.contains.toLowerCase());
  }
  return true;
}

const TENANT_ID = randomUUID();

function adminPrincipal(): AuthPrincipal {
  return { userId: randomUUID(), tenantId: TENANT_ID, role: 'ADMIN', clientScope: [] };
}

function buildService(): { service: ClientsService; db: InMemoryDb } {
  const db = new InMemoryDb();
  const ctx = db.asContextService();
  const service = new ClientsService(
    ctx,
    new TenancyService(),
    new RbacService(),
    // Catalog is unused by the 8.6 scenarios; a no-op membership check suffices.
    { assertItemTypesInCatalog: async () => undefined } as unknown as ItemCatalogService,
  );
  return { service, db };
}

describe('ClientsService', () => {
  describe('add-client wizard create (Req 4.1)', () => {
    it('creates a client whose clientId equals its own id (self Client Scope)', async () => {
      const { service } = buildService();
      const created = await service.create(adminPrincipal(), {
        name: 'Grand Hotel',
        clientType: 'HOTEL',
        fastTat: false,
      });
      expect(created.id).toBe(created.clientId);
      expect(created.isActive).toBe(true);
    });

    it('denies create for a non-admin role at the service layer (Req 2.6)', async () => {
      const { service } = buildService();
      const worker: AuthPrincipal = {
        userId: randomUUID(),
        tenantId: TENANT_ID,
        role: 'DELIVERY_BOY',
        clientScope: [randomUUID()],
      };
      await expect(
        service.create(worker, { name: 'X', clientType: 'HOTEL', fastTat: false }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
    });
  });

  describe('fast-TAT restricted to Hotel (Req 4.5)', () => {
    it('allows fast-TAT for a Hotel client', async () => {
      const { service } = buildService();
      const created = await service.create(adminPrincipal(), {
        name: 'Fast Hotel',
        clientType: 'HOTEL',
        fastTat: true,
      });
      expect(created.fastTat).toBe(true);
    });

    it.each(['HOSTEL', 'PG', 'COACHING_CENTER', 'SCHOOL'] as const)(
      'rejects fast-TAT for a non-Hotel client type %s',
      async (clientType) => {
        const { service } = buildService();
        await expect(
          service.create(adminPrincipal(), { name: 'No Fast', clientType, fastTat: true }),
        ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      },
    );
  });

  describe('schedule requires exactly two distinct weekdays (Req 4.4)', () => {
    async function seedClient(service: ClientsService): Promise<string> {
      const c = await service.create(adminPrincipal(), {
        name: 'Sched Client',
        clientType: 'SCHOOL',
        fastTat: false,
      });
      return c.id;
    }

    it('accepts exactly two distinct weekdays, mapping pickup then delivery', async () => {
      const { service } = buildService();
      const id = await seedClient(service);
      const rows = await service.setSchedule(adminPrincipal(), id, { weekdays: [1, 4] });
      expect(rows).toEqual(
        expect.arrayContaining([
          { weekday: 1, kind: 'PICKUP' },
          { weekday: 4, kind: 'DELIVERY' },
        ]),
      );
    });

    it.each([
      { weekdays: [1] as number[], why: 'one weekday' },
      { weekdays: [1, 2, 3] as number[], why: 'three weekdays' },
      { weekdays: [] as number[], why: 'zero weekdays' },
      { weekdays: [3, 3] as number[], why: 'duplicate weekday' },
      { weekdays: [1, 7] as number[], why: 'out-of-range weekday' },
    ])('rejects $why', async ({ weekdays }) => {
      const { service } = buildService();
      const id = await seedClient(service);
      await expect(
        service.setSchedule(adminPrincipal(), id, { weekdays } as { weekdays: number[] }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    });
  });

  describe('deactivation retains history (Req 4.6)', () => {
    it('flips isActive to false without hard-deleting the client or its schedule', async () => {
      const { service, db } = buildService();
      const created = await service.create(adminPrincipal(), {
        name: 'Closing Client',
        clientType: 'PG',
        fastTat: false,
      });
      await service.setSchedule(adminPrincipal(), created.id, { weekdays: [2, 5] });

      const deactivated = await service.deactivate(adminPrincipal(), created.id);
      expect(deactivated.isActive).toBe(false);

      // History retained: the row still exists (not hard-deleted) and schedule rows remain.
      const stored = db.clients.find((c) => c.id === created.id);
      expect(stored).toBeDefined();
      expect(stored?.deletedAt).toBeNull();
      expect(db.schedules.filter((s) => s.clientId === created.id)).toHaveLength(2);
    });

    it('excludes a deactivated client from the active roster filter (Req 4.2/4.6)', async () => {
      const { service } = buildService();
      const created = await service.create(adminPrincipal(), {
        name: 'Roster Client',
        clientType: 'HOTEL',
        fastTat: false,
      });
      await service.deactivate(adminPrincipal(), created.id);

      const active = await service.list(adminPrincipal(), { active: true });
      expect(active.map((c) => c.id)).not.toContain(created.id);

      const inactive = await service.list(adminPrincipal(), { active: false });
      expect(inactive.map((c) => c.id)).toContain(created.id);
    });
  });
});
