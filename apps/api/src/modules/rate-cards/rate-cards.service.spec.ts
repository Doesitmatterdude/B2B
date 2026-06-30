import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import type { RequestContext } from '../tenancy/request-context';
import { TenancyService } from '../tenancy/tenancy.service';
import { RateCardsService } from './rate-cards.service';

/**
 * Unit tests for the rate card service (task 11.1).
 *
 * Validates the behaviours called out by the task:
 *  - rate card upsert/list round-trip (Req 23.2)
 *  - upsert is keyed by item type (re-pricing updates rather than duplicates)
 *  - storage performs NO invoicing (purely CRUD — Req 23.1)
 *
 * The rate-card logic (RBAC layering, BigInt paise serialization, per-item-type
 * upsert) is the real production code; only the persistence boundary is replaced
 * by a deterministic in-memory store, mirroring the project's existing
 * item-catalog/clients unit tests. The real {@link TenancyService} and
 * {@link RbacService} are used unmodified.
 */

interface RateCardRow {
  id: string;
  tenantId: string;
  clientId: string;
  itemTypeId: string;
  pricePaise: bigint;
  deletedAt: Date | null;
}

interface ClientRow {
  id: string;
  tenantId: string;
}

/** Minimal in-memory stand-in for the Prisma slice the rate-card service uses. */
class InMemoryDb {
  readonly clients: ClientRow[] = [];
  readonly rateCards: RateCardRow[] = [];

  seedClient(tenantId: string, id: string): void {
    this.clients.push({ id, tenantId });
  }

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
      async findUnique(args: { where: { id: string } }) {
        const row = db.clients.find(
          (c) => c.id === args.where.id && c.tenantId === tenantId,
        );
        return row ? { id: row.id } : null;
      },
    };
    const rateCard = {
      async findFirst(args: { where: { clientId: string; itemTypeId: string } }) {
        const row = db.rateCards.find(
          (r) =>
            r.tenantId === tenantId &&
            r.deletedAt === null &&
            r.clientId === args.where.clientId &&
            r.itemTypeId === args.where.itemTypeId,
        );
        return row ? { id: row.id } : null;
      },
      async create(args: { data: Record<string, unknown> }) {
        const d = args.data;
        const row: RateCardRow = {
          id: d.id as string,
          tenantId: d.tenantId as string,
          clientId: d.clientId as string,
          itemTypeId: d.itemTypeId as string,
          pricePaise: d.pricePaise as bigint,
          deletedAt: null,
        };
        db.rateCards.push(row);
        return { ...row };
      },
      async update(args: { where: { id: string }; data: { pricePaise: bigint } }) {
        const row = db.rateCards.find((r) => r.id === args.where.id);
        if (!row) throw new Error('not found');
        row.pricePaise = args.data.pricePaise;
        return { ...row };
      },
      async findMany(args: { where: { clientId: string } }) {
        return db.rateCards
          .filter(
            (r) =>
              r.tenantId === tenantId &&
              r.deletedAt === null &&
              r.clientId === args.where.clientId,
          )
          .sort((a, b) => a.itemTypeId.localeCompare(b.itemTypeId))
          .map((r) => ({ ...r }));
      },
    };
    return { client, rateCard } as unknown as Prisma.TransactionClient;
  }
}

const TENANT_ID = randomUUID();

function adminPrincipal(): AuthPrincipal {
  return { userId: randomUUID(), tenantId: TENANT_ID, role: 'ADMIN', clientScope: [] };
}

function buildService(): { service: RateCardsService; db: InMemoryDb } {
  const db = new InMemoryDb();
  const service = new RateCardsService(
    db.asContextService(),
    new TenancyService(),
    new RbacService(),
  );
  return { service, db };
}

describe('RateCardsService', () => {
  describe('upsert/list round-trip (Req 23.2)', () => {
    it('persists new rate cards and lists them back with identical paise values', async () => {
      const { service, db } = buildService();
      const clientId = randomUUID();
      db.seedClient(TENANT_ID, clientId);
      const itemA = randomUUID();
      const itemB = randomUUID();

      const upserted = await service.upsert(adminPrincipal(), clientId, {
        rateCards: [
          { itemTypeId: itemA, pricePaise: 1500 },
          { itemTypeId: itemB, pricePaise: 250 },
        ],
      });
      expect(upserted).toHaveLength(2);

      const listed = await service.list(adminPrincipal(), clientId);
      const byItem = new Map(listed.map((rc) => [rc.itemTypeId, rc.pricePaise]));
      expect(byItem.get(itemA)).toBe(1500);
      expect(byItem.get(itemB)).toBe(250);
      // Serialized as a plain number (BigInt paise -> safe-integer number).
      expect(typeof listed[0].pricePaise).toBe('number');
    });

    it('re-prices an existing item type in place rather than creating a duplicate', async () => {
      const { service, db } = buildService();
      const clientId = randomUUID();
      db.seedClient(TENANT_ID, clientId);
      const itemA = randomUUID();

      await service.upsert(adminPrincipal(), clientId, {
        rateCards: [{ itemTypeId: itemA, pricePaise: 1000 }],
      });
      await service.upsert(adminPrincipal(), clientId, {
        rateCards: [{ itemTypeId: itemA, pricePaise: 2000 }],
      });

      const listed = await service.list(adminPrincipal(), clientId);
      expect(listed).toHaveLength(1);
      expect(listed[0].pricePaise).toBe(2000);
    });

    it('accepts a zero price (stored, never invoiced — Req 23.1)', async () => {
      const { service, db } = buildService();
      const clientId = randomUUID();
      db.seedClient(TENANT_ID, clientId);
      const itemA = randomUUID();

      const [row] = await service.upsert(adminPrincipal(), clientId, {
        rateCards: [{ itemTypeId: itemA, pricePaise: 0 }],
      });
      expect(row.pricePaise).toBe(0);
    });
  });

  describe('scope + RBAC enforcement', () => {
    it('rejects upsert for an unknown/out-of-scope client with CROSS_SCOPE', async () => {
      const { service } = buildService();
      await expect(
        service.upsert(adminPrincipal(), randomUUID(), {
          rateCards: [{ itemTypeId: randomUUID(), pricePaise: 100 }],
        }),
      ).rejects.toMatchObject({ code: 'CROSS_SCOPE' });
    });

    it('denies a non-admin role at the service layer (Req 2.6)', async () => {
      const { service, db } = buildService();
      const clientId = randomUUID();
      db.seedClient(TENANT_ID, clientId);
      const worker: AuthPrincipal = {
        userId: randomUUID(),
        tenantId: TENANT_ID,
        role: 'PACKER',
        clientScope: [clientId],
      };
      await expect(
        service.upsert(worker, clientId, {
          rateCards: [{ itemTypeId: randomUUID(), pricePaise: 100 }],
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
    });
  });
});
