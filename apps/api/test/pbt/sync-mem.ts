import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { ClientType, LotStatus } from '@bls/shared';
import {
  ContextService,
  type RequestContext,
} from '../../src/prisma/context.service';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import { RbacService } from '../../src/modules/rbac/rbac.service';
import { TenancyService } from '../../src/modules/tenancy/tenancy.service';
import { CountEntriesService } from '../../src/modules/counts/count-entries.service';
import { Stage1PickupService } from '../../src/modules/counts/stage1-pickup.service';
import { SyncService } from '../../src/modules/sync/sync.service';

/**
 * In-memory harness for the offline-sync property tests (Properties 2 and 27).
 *
 * It exercises the REAL {@link SyncService} (+ the real {@link Stage1PickupService},
 * {@link CountEntriesService}, {@link TenancyService}, {@link RbacService}) and
 * replaces ONLY the persistence boundary with a deterministic in-memory store
 * that models:
 *   - tenant-scoped reads/writes (as Postgres RLS would),
 *   - the `(tenantId, idempotencyKey)` unique constraints on `Lot` and
 *     `CountEntry` (idempotent create — Req 8.9, 16.3), and
 *   - version-guarded `updateMany` (optimistic concurrency — Req 16.7, 16.8).
 *
 * Mirrors the existing `stage1-mem.ts` approach so the sync tests run fast with
 * no live database.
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
  status: LotStatus;
  idempotencyKey: string;
  version: number;
  blocked: boolean;
  deliveredPending: boolean;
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

export class SyncMemDb {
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

  /** Seed a lot directly with a chosen version (for the version-conflict property). */
  seedLot(
    tenantId: string,
    clientId: string,
    version: number,
    status: LotStatus = 'COLLECTED',
  ): string {
    const id = randomUUID();
    this.lots.push({
      id,
      tenantId,
      clientId,
      status,
      idempotencyKey: randomUUID(),
      version,
      blocked: false,
      deliveredPending: false,
      stage1At: new Date(),
      deletedAt: null,
    });
    return id;
  }

  lotById(id: string): LotRow | undefined {
    return this.lots.find((l) => l.id === id);
  }

  countLotsForKey(tenantId: string, idempotencyKey: string): number {
    return this.lots.filter(
      (l) => l.tenantId === tenantId && l.idempotencyKey === idempotencyKey,
    ).length;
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
      blocked: row.blocked,
      deliveredPending: row.deliveredPending,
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
              l.idempotencyKey ===
              args.where.tenantId_idempotencyKey.idempotencyKey
            );
          }
          return false;
        });
        return row ? db.lotResult(row) : null;
      },
      async create(args: { data: Record<string, unknown> }) {
        const key = args.data.idempotencyKey as string;
        if (
          db.lots.some((l) => l.tenantId === tenantId && l.idempotencyKey === key)
        ) {
          throw new UniqueViolation('tenantId,idempotencyKey');
        }
        const row: LotRow = {
          id: args.data.id as string,
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          status: (args.data.status as LotStatus) ?? 'COLLECTED',
          idempotencyKey: key,
          version: (args.data.version as number) ?? 0,
          blocked: false,
          deliveredPending: false,
          stage1At: (args.data.stage1At as Date) ?? null,
          deletedAt: null,
        };
        db.lots.push(row);
        return { id: row.id };
      },
      async updateMany(args: {
        where: { id: string; version?: number };
        data: Record<string, unknown>;
      }) {
        const rows = db.lots.filter((l) => {
          if (l.tenantId !== tenantId || l.deletedAt !== null) return false;
          if (l.id !== args.where.id) return false;
          if (
            typeof args.where.version === 'number' &&
            l.version !== args.where.version
          ) {
            return false;
          }
          return true;
        });
        for (const row of rows) {
          const v = args.data.version as { increment?: number } | undefined;
          if (v?.increment) row.version += v.increment;
          if (typeof args.data.deliveredPending === 'boolean') {
            row.deliveredPending = args.data.deliveredPending;
          }
          if (typeof args.data.blocked === 'boolean') {
            row.blocked = args.data.blocked;
          }
        }
        return { count: rows.length };
      },
    };
    const client = {
      async findUnique(args: { where: { id: string } }) {
        const row = db.clients.find(
          (c) =>
            c.id === args.where.id &&
            c.tenantId === tenantId &&
            c.deletedAt === null,
        );
        return row ? { id: row.id } : null;
      },
    };
    const clientBag = {
      async findMany(args: { where: { id: { in: string[] } } }) {
        const ids = new Set(args.where.id.in);
        return db.bags
          .filter(
            (b) =>
              b.tenantId === tenantId && b.deletedAt === null && ids.has(b.id),
          )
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
      async update(args: {
        where: { id: string };
        data: Record<string, unknown>;
      }) {
        const row = db.lotItems.find(
          (i) => i.id === args.where.id && i.tenantId === tenantId,
        );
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
        if (
          db.countEntries.some(
            (e) => e.tenantId === tenantId && e.idempotencyKey === key,
          )
        ) {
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
      async update(args: {
        where: { id: string };
        data: { supersededById: string };
      }) {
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

export function buildSyncService(): { service: SyncService; db: SyncMemDb } {
  const db = new SyncMemDb();
  const context = db.asContextService();
  const tenancy = new TenancyService();
  const rbac = new RbacService();
  const countEntries = new CountEntriesService();
  const stage1 = new Stage1PickupService(context, tenancy, rbac, countEntries);
  const service = new SyncService(context, tenancy, rbac, stage1);
  return { service, db };
}

/** A Delivery_Boy principal scoped to one client (offline field worker — Req 2.3). */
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
