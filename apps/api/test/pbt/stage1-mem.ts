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
import { CountEntriesService } from '../../src/modules/counts/count-entries.service';
import { Stage1PickupService } from '../../src/modules/counts/stage1-pickup.service';

/**
 * In-memory harness for the Stage 1 pickup property/unit tests (Properties 6, 7).
 *
 * It exercises the REAL {@link Stage1PickupService} + {@link CountEntriesService}
 * together with the real {@link TenancyService} and {@link RbacService}; only the
 * persistence boundary is replaced by a deterministic in-memory store that
 * models tenant-scoped reads/writes (as Postgres RLS would) and the
 * `(tenantId, idempotencyKey)` lot dedupe unique constraint (Req 8.9). This
 * mirrors the existing `bags-mem.ts` / `clients.service.spec.ts` approach.
 */

interface ClientRow {
  id: string;
  tenantId: string;
  clientType: ClientType;
  deletedAt: Date | null;
}
interface BagRow {
  id: string;
  tenantId: string;
  clientId: string;
  status: 'ACTIVE' | 'INACTIVE';
  deletedAt: Date | null;
}
interface LotRow {
  id: string;
  tenantId: string;
  clientId: string;
  status: string;
  idempotencyKey: string;
  version: number;
  stage1At: Date | null;
  deletedAt: Date | null;
}
interface LotItemRow {
  id: string;
  tenantId: string;
  clientId: string;
  lotId: string;
  bagId: string | null;
  itemTypeId: string;
  stage1Count: number;
  version: number;
  deletedAt: Date | null;
}
interface CountEntryRow {
  id: string;
  tenantId: string;
  clientId: string;
  lotItemId: string;
  stage: string;
  quantity: number;
  idempotencyKey: string;
  supersededById: string | null;
}
interface SignatureRow {
  id: string;
  tenantId: string;
  clientId: string;
  lotId: string;
  stage: string;
  mediaFileId: string;
  gpsLat: number | null;
  gpsLng: number | null;
}

class UniqueViolation extends Error {
  readonly code = 'P2002';
  constructor(target: string) {
    super(`Unique constraint failed on the fields: (${target})`);
    this.name = 'PrismaClientKnownRequestError';
  }
}

export class Stage1MemDb {
  readonly clients: ClientRow[] = [];
  readonly bags: BagRow[] = [];
  readonly lots: LotRow[] = [];
  readonly lotItems: LotItemRow[] = [];
  readonly countEntries: CountEntryRow[] = [];
  readonly signatures: SignatureRow[] = [];

  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  seedClient(tenantId: string, clientType: ClientType = 'SCHOOL'): string {
    const id = randomUUID();
    this.clients.push({ id, tenantId, clientType, deletedAt: null });
    return id;
  }

  seedBag(
    tenantId: string,
    clientId: string,
    status: 'ACTIVE' | 'INACTIVE',
  ): string {
    const id = randomUUID();
    this.bags.push({ id, tenantId, clientId, status, deletedAt: null });
    return id;
  }

  private lotItemsFor(lotId: string) {
    return this.lotItems
      .filter((i) => i.lotId === lotId && i.deletedAt === null)
      .map((i) => ({
        itemTypeId: i.itemTypeId,
        bagId: i.bagId,
        stage1Count: i.stage1Count,
      }));
  }

  private lotResult(row: LotRow) {
    return {
      id: row.id,
      clientId: row.clientId,
      status: row.status,
      version: row.version,
      stage1At: row.stage1At,
      items: this.lotItemsFor(row.id),
    };
  }

  private txForTenant(tenantId: string): Prisma.TransactionClient {
    const db = this;
    const lot = {
      async findUnique(args: {
        where: {
          id?: string;
          tenantId_idempotencyKey?: { tenantId: string; idempotencyKey: string };
        };
      }) {
        const row = db.lots.find((l) => {
          if (l.tenantId !== tenantId || l.deletedAt !== null) return false;
          if (args.where.id) return l.id === args.where.id;
          if (args.where.tenantId_idempotencyKey) {
            return (
              l.idempotencyKey === args.where.tenantId_idempotencyKey.idempotencyKey
            );
          }
          return false;
        });
        return row ? db.lotResult(row) : null;
      },
      async create(args: { data: Record<string, unknown> }) {
        const key = args.data.idempotencyKey as string;
        if (db.lots.some((l) => l.tenantId === tenantId && l.idempotencyKey === key)) {
          throw new UniqueViolation('tenantId,idempotencyKey');
        }
        const row: LotRow = {
          id: args.data.id as string,
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          status: args.data.status as string,
          idempotencyKey: key,
          version: (args.data.version as number) ?? 0,
          stage1At: (args.data.stage1At as Date) ?? null,
          deletedAt: null,
        };
        db.lots.push(row);
        return { id: row.id };
      },
    };
    const client = {
      async findUnique(args: { where: { id: string } }) {
        const row = db.clients.find(
          (c) => c.id === args.where.id && c.tenantId === tenantId && c.deletedAt === null,
        );
        return row ? { id: row.id } : null;
      },
    };
    const clientBag = {
      async findMany(args: { where: { id: { in: string[] } } }) {
        const ids = new Set(args.where.id.in);
        return db.bags
          .filter((b) => b.tenantId === tenantId && b.deletedAt === null && ids.has(b.id))
          .map((b) => ({ id: b.id, clientId: b.clientId, status: b.status }));
      },
    };
    const lotItem = {
      async create(args: { data: Record<string, unknown> }) {
        const row: LotItemRow = {
          id: args.data.id as string,
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          lotId: args.data.lotId as string,
          bagId: (args.data.bagId as string) ?? null,
          itemTypeId: args.data.itemTypeId as string,
          stage1Count: (args.data.stage1Count as number) ?? 0,
          version: (args.data.version as number) ?? 0,
          deletedAt: null,
        };
        db.lotItems.push(row);
        return { id: row.id };
      },
      async update(args: { where: { id: string }; data: Record<string, unknown> }) {
        const row = db.lotItems.find((i) => i.id === args.where.id && i.tenantId === tenantId);
        if (!row) throw new Error('lotItem not found');
        if (typeof args.data.stage1Count === 'number') {
          row.stage1Count = args.data.stage1Count;
        }
        const v = args.data.version as { increment?: number } | undefined;
        if (v?.increment) row.version += v.increment;
        return { id: row.id };
      },
    };
    const countEntry = {
      async findFirst(args: {
        where: { lotItemId: string; stage: string; supersededById: null };
      }) {
        const row = db.countEntries.find(
          (e) =>
            e.tenantId === tenantId &&
            e.lotItemId === args.where.lotItemId &&
            e.stage === args.where.stage &&
            e.supersededById === null,
        );
        return row ? { id: row.id } : null;
      },
      async create(args: { data: Record<string, unknown> }) {
        const key = args.data.idempotencyKey as string;
        if (db.countEntries.some((e) => e.tenantId === tenantId && e.idempotencyKey === key)) {
          throw new UniqueViolation('tenantId,idempotencyKey');
        }
        const row: CountEntryRow = {
          id: args.data.id as string,
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          lotItemId: args.data.lotItemId as string,
          stage: args.data.stage as string,
          quantity: args.data.quantity as number,
          idempotencyKey: key,
          supersededById: null,
        };
        db.countEntries.push(row);
        return { id: row.id };
      },
      async update(args: { where: { id: string }; data: { supersededById: string } }) {
        const row = db.countEntries.find((e) => e.id === args.where.id);
        if (row) row.supersededById = args.data.supersededById;
        return { id: args.where.id };
      },
    };
    const signature = {
      async create(args: { data: Record<string, unknown> }) {
        const row: SignatureRow = {
          id: randomUUID(),
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          lotId: args.data.lotId as string,
          stage: args.data.stage as string,
          mediaFileId: args.data.mediaFileId as string,
          gpsLat: (args.data.gpsLat as number) ?? null,
          gpsLng: (args.data.gpsLng as number) ?? null,
        };
        db.signatures.push(row);
        return { id: row.id };
      },
    };
    return {
      lot,
      client,
      clientBag,
      lotItem,
      countEntry,
      signature,
    } as unknown as Prisma.TransactionClient;
  }
}

export function buildStage1Service(): {
  service: Stage1PickupService;
  db: Stage1MemDb;
} {
  const db = new Stage1MemDb();
  const service = new Stage1PickupService(
    db.asContextService(),
    new TenancyService(),
    new RbacService(),
    new CountEntriesService(),
  );
  return { service, db };
}

/** A Delivery_Boy principal scoped to one client (Stage 1 worker — Req 2.3). */
export function deliveryBoyPrincipal(
  tenantId: string,
  clientId: string,
): AuthPrincipal {
  return {
    userId: randomUUID(),
    tenantId,
    role: 'DELIVERY_BOY',
    clientScope: [clientId],
  };
}
