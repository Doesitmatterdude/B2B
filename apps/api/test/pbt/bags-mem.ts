import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { ClientType } from '@bls/shared';
import {
  ContextService,
  type RequestContext,
} from '../../src/prisma/context.service';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import { RbacService } from '../../src/modules/rbac/rbac.service';
import { TenancyService } from '../../src/modules/tenancy/tenancy.service';
import { BagsService } from '../../src/modules/bags/bags.service';

/**
 * In-memory harness for the Bag property tests (Properties 16, 17, 18).
 *
 * It exercises the REAL {@link BagsService} (eligibility, tag-number uniqueness
 * mapping, totals aggregation) together with the real {@link TenancyService} and
 * {@link RbacService}; only the persistence boundary is replaced by a
 * deterministic in-memory store — mirroring the project's existing
 * `clients.service.spec.ts` / `item-catalog.service.spec.ts` unit-test approach.
 *
 * The store models the two behaviours the DB would otherwise enforce:
 *  - tenant-scoped reads/writes (as Postgres RLS does), and
 *  - a GLOBAL unique constraint on `ClientBag.tagNumber` (Req 7.4) whose
 *    violation is raised as a `P2002`-coded error, exactly as Prisma surfaces a
 *    unique-constraint violation — so the test verifies the service maps it to
 *    `TAG_NUMBER_DUPLICATE`.
 */

interface ClientRow {
  id: string;
  tenantId: string;
  clientId: string;
  clientType: ClientType;
  deletedAt: Date | null;
}

interface BagRow {
  id: string;
  tenantId: string;
  clientId: string;
  label: string;
  description: string;
  tagNumber: string;
  status: 'ACTIVE' | 'INACTIVE';
  createdAt: number;
  deletedAt: Date | null;
}

interface LotItemRow {
  id: string;
  tenantId: string;
  clientId: string;
  bagId: string | null;
  stage1Count: number;
  deletedAt: Date | null;
}

/** A `P2002`-coded error mirroring Prisma's unique-constraint violation. */
class UniqueViolation extends Error {
  readonly code = 'P2002';
  constructor(target: string) {
    super(`Unique constraint failed on the fields: (${target})`);
    this.name = 'PrismaClientKnownRequestError';
  }
}

export class BagsMemDb {
  readonly clients: ClientRow[] = [];
  readonly bags: BagRow[] = [];
  readonly lotItems: LotItemRow[] = [];
  private clock = 0;

  /** Build a fake {@link ContextService} that runs `fn` against the store. */
  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  /** Seed a client directly (bypassing the service). */
  seedClient(tenantId: string, clientType: ClientType): string {
    const id = randomUUID();
    this.clients.push({ id, tenantId, clientId: id, clientType, deletedAt: null });
    return id;
  }

  /** Seed a bag directly (bypassing the service). */
  seedBag(
    tenantId: string,
    clientId: string,
    status: 'ACTIVE' | 'INACTIVE',
    tagNumber: string,
    label = 'bag',
  ): string {
    const id = randomUUID();
    this.bags.push({
      id,
      tenantId,
      clientId,
      label,
      description: '',
      tagNumber,
      status,
      createdAt: this.clock++,
      deletedAt: null,
    });
    return id;
  }

  /** Seed a LotItem carrying a Stage 1 count against a bag (bypassing the service). */
  seedLotItem(
    tenantId: string,
    clientId: string,
    bagId: string | null,
    stage1Count: number,
  ): void {
    this.lotItems.push({
      id: randomUUID(),
      tenantId,
      clientId,
      bagId,
      stage1Count,
      deletedAt: null,
    });
  }

  private txForTenant(tenantId: string): Prisma.TransactionClient {
    const db = this;
    const client = {
      async findUnique(args: { where: { id: string } }) {
        const row = db.clients.find(
          (r) =>
            r.id === args.where.id && r.tenantId === tenantId && r.deletedAt === null,
        );
        return row ? { id: row.id, clientType: row.clientType } : null;
      },
    };
    const clientBag = {
      async create(args: { data: Record<string, unknown> }) {
        const tag = args.data.tagNumber as string;
        // GLOBAL unique constraint on tagNumber (Req 7.4) across all tenants.
        const clash = db.bags.find((b) => b.tagNumber === tag && b.deletedAt === null);
        if (clash) throw new UniqueViolation('tagNumber');
        const row: BagRow = {
          id: args.data.id as string,
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          label: args.data.label as string,
          description: (args.data.description as string) ?? '',
          tagNumber: tag,
          status: args.data.status as 'ACTIVE' | 'INACTIVE',
          createdAt: db.clock++,
          deletedAt: null,
        };
        db.bags.push(row);
        return select(row);
      },
      async findUnique(args: { where: { id: string } }) {
        const row = db.bags.find(
          (b) =>
            b.id === args.where.id && b.tenantId === tenantId && b.deletedAt === null,
        );
        return row ? { id: row.id } : null;
      },
      async update(args: { where: { id: string }; data: Record<string, unknown> }) {
        const row = db.bags.find(
          (b) => b.id === args.where.id && b.tenantId === tenantId,
        );
        if (!row) throw new Error('not found');
        if (args.data.status !== undefined) {
          row.status = args.data.status as 'ACTIVE' | 'INACTIVE';
        }
        return select(row);
      },
      async findMany(args: { where: { clientId: string } }) {
        return db.bags
          .filter(
            (b) =>
              b.tenantId === tenantId &&
              b.clientId === args.where.clientId &&
              b.deletedAt === null,
          )
          .sort((a, b) => a.createdAt - b.createdAt)
          .map((b) => ({
            id: b.id,
            label: b.label,
            tagNumber: b.tagNumber,
            status: b.status,
          }));
      },
    };
    const lotItem = {
      async findMany(args: { where: { clientId: string } }) {
        return db.lotItems
          .filter(
            (i) =>
              i.tenantId === tenantId &&
              i.clientId === args.where.clientId &&
              i.bagId !== null &&
              i.deletedAt === null,
          )
          .map((i) => ({ bagId: i.bagId, stage1Count: i.stage1Count }));
      },
    };
    return { client, clientBag, lotItem } as unknown as Prisma.TransactionClient;

    function select(row: BagRow) {
      return {
        id: row.id,
        clientId: row.clientId,
        label: row.label,
        description: row.description,
        tagNumber: row.tagNumber,
        status: row.status,
      };
    }
  }
}

/** Build a {@link BagsService} bound to a fresh in-memory store. */
export function buildBagsService(): { service: BagsService; db: BagsMemDb } {
  const db = new BagsMemDb();
  const service = new BagsService(
    db.asContextService(),
    new TenancyService(),
    new RbacService(),
  );
  return { service, db };
}

/** An Admin principal for the given tenant. */
export function adminPrincipal(tenantId: string): AuthPrincipal {
  return { userId: randomUUID(), tenantId, role: 'ADMIN', clientScope: [] };
}
