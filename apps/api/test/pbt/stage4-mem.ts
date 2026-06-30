import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  ContextService,
  type RequestContext,
} from '../../src/prisma/context.service';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import { RbacService } from '../../src/modules/rbac/rbac.service';
import { TenancyService } from '../../src/modules/tenancy/tenancy.service';
import { CountEntriesService } from '../../src/modules/counts/count-entries.service';
import { Stage4DeliveryService } from '../../src/modules/counts/stage4-delivery.service';

/**
 * In-memory harness for Stage 4 delivery property tests (Property 14). It
 * exercises the REAL {@link Stage4DeliveryService} and
 * {@link CountEntriesService}; only the persistence boundary is replaced by a
 * deterministic in-memory store. Mirrors `stage3-mem.ts`.
 */

interface LotRow {
  id: string;
  tenantId: string;
  clientId: string;
  status: string;
  blocked: boolean;
  version: number;
  deliveredPending: boolean;
  completedAt: Date | null;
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
  stage2Count: number | null;
  stage3Count: number | null;
  stage4Count: number | null;
  version: number;
  deletedAt: Date | null;
}
interface CountEntryRow {
  id: string;
  tenantId: string;
  lotItemId: string;
  stage: string;
  quantity: number;
  idempotencyKey: string;
  supersededById: string | null;
}
interface PendingItemRow {
  id: string;
  tenantId: string;
  clientId: string;
  lotId: string;
  bagId: string | null;
  itemTypeId: string;
  kind: string;
  quantity: number;
  resolved: boolean;
  resolvedAt: Date | null;
  deletedAt: Date | null;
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
interface HistoryRow {
  id: string;
  tenantId: string;
  lotId: string;
  fromStatus: string | null;
  toStatus: string;
  actingUserId: string;
}

export class Stage4MemDb {
  readonly lots: LotRow[] = [];
  readonly lotItems: LotItemRow[] = [];
  readonly countEntries: CountEntryRow[] = [];
  readonly pendingItems: PendingItemRow[] = [];
  readonly signatures: SignatureRow[] = [];
  readonly history: HistoryRow[] = [];

  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  /**
   * Seed a READY lot with items carrying Stage 1/2/3 counts (and non-superseded
   * entries so the workflow machine treats stages 1-3 as complete) — the
   * precondition for a Stage 4 delivery count.
   */
  seedReadyLot(opts: {
    tenantId: string;
    clientId: string;
    items: {
      itemTypeId: string;
      bagId: string | null;
      stage1: number;
      stage2: number;
      stage3: number;
    }[];
  }): string {
    const lotId = randomUUID();
    this.lots.push({
      id: lotId,
      tenantId: opts.tenantId,
      clientId: opts.clientId,
      status: 'READY',
      blocked: false,
      version: 0,
      deliveredPending: false,
      completedAt: null,
      deletedAt: null,
    });
    for (const item of opts.items) {
      const lotItemId = randomUUID();
      this.lotItems.push({
        id: lotItemId,
        tenantId: opts.tenantId,
        clientId: opts.clientId,
        lotId,
        bagId: item.bagId,
        itemTypeId: item.itemTypeId,
        stage1Count: item.stage1,
        stage2Count: item.stage2,
        stage3Count: item.stage3,
        stage4Count: null,
        version: 0,
        deletedAt: null,
      });
      for (const [stage, quantity] of [
        ['STAGE_1', item.stage1],
        ['STAGE_2', item.stage2],
        ['STAGE_3', item.stage3],
      ] as const) {
        this.countEntries.push({
          id: randomUUID(),
          tenantId: opts.tenantId,
          lotItemId,
          stage,
          quantity,
          idempotencyKey: randomUUID(),
          supersededById: null,
        });
      }
    }
    return lotId;
  }

  lotById(lotId: string): LotRow | undefined {
    return this.lots.find((l) => l.id === lotId);
  }

  pendingForLot(lotId: string): PendingItemRow[] {
    return this.pendingItems.filter(
      (p) => p.lotId === lotId && p.deletedAt === null,
    );
  }

  unresolvedPendingForLot(lotId: string): PendingItemRow[] {
    return this.pendingForLot(lotId).filter((p) => !p.resolved);
  }

  private txForTenant(tenantId: string): Prisma.TransactionClient {
    const db = this;
    const lot = {
      async findUnique(args: { where: { id?: string } }) {
        const row = db.lots.find(
          (l) =>
            l.tenantId === tenantId &&
            l.deletedAt === null &&
            l.id === args.where.id,
        );
        if (!row) return null;
        return {
          id: row.id,
          clientId: row.clientId,
          status: row.status,
          blocked: row.blocked,
          version: row.version,
          deliveredPending: row.deliveredPending,
          items: db.lotItems
            .filter(
              (i) =>
                i.lotId === row.id &&
                i.tenantId === tenantId &&
                i.deletedAt === null,
            )
            .map((i) => ({
              id: i.id,
              itemTypeId: i.itemTypeId,
              bagId: i.bagId,
              stage3Count: i.stage3Count,
              stage4Count: i.stage4Count,
            })),
        };
      },
      async update(args: {
        where: { id: string };
        data: Record<string, unknown>;
      }) {
        const row = db.lots.find(
          (l) => l.id === args.where.id && l.tenantId === tenantId,
        );
        if (!row) throw new Error('lot not found');
        if (typeof args.data.status === 'string') row.status = args.data.status;
        if (typeof args.data.blocked === 'boolean')
          row.blocked = args.data.blocked;
        if (typeof args.data.deliveredPending === 'boolean')
          row.deliveredPending = args.data.deliveredPending;
        if (args.data.completedAt) row.completedAt = args.data.completedAt as Date;
        const v = args.data.version as { increment?: number } | undefined;
        if (v?.increment) row.version += v.increment;
        return { id: row.id };
      },
    };
    const lotItem = {
      async update(args: {
        where: { id: string };
        data: Record<string, unknown>;
      }) {
        const row = db.lotItems.find(
          (i) => i.id === args.where.id && i.tenantId === tenantId,
        );
        if (!row) throw new Error('lotItem not found');
        if (typeof args.data.stage4Count === 'number') {
          row.stage4Count = args.data.stage4Count;
        }
        const v = args.data.version as { increment?: number } | undefined;
        if (v?.increment) row.version += v.increment;
        return { id: row.id };
      },
    };
    const countEntry = {
      async findFirst(args: {
        where: {
          idempotencyKey?: string;
          lotItemId?: string;
          stage?: string;
          supersededById?: null;
        };
      }) {
        const row = db.countEntries.find((e) => {
          if (e.tenantId !== tenantId) return false;
          if (args.where.idempotencyKey !== undefined) {
            return e.idempotencyKey === args.where.idempotencyKey;
          }
          return (
            e.lotItemId === args.where.lotItemId &&
            e.stage === args.where.stage &&
            e.supersededById === null
          );
        });
        return row ? { id: row.id } : null;
      },
      async findMany(args: {
        where: { lotItemId: { in: string[] }; supersededById: null };
      }) {
        const ids = new Set(args.where.lotItemId.in);
        return db.countEntries
          .filter(
            (e) =>
              e.tenantId === tenantId &&
              ids.has(e.lotItemId) &&
              e.supersededById === null,
          )
          .map((e) => ({ stage: e.stage }));
      },
      async create(args: { data: Record<string, unknown> }) {
        const key = args.data.idempotencyKey as string;
        if (
          db.countEntries.some(
            (e) => e.tenantId === tenantId && e.idempotencyKey === key,
          )
        ) {
          throw Object.assign(new Error('Unique constraint failed'), {
            code: 'P2002',
          });
        }
        const row: CountEntryRow = {
          id: args.data.id as string ?? randomUUID(),
          tenantId: args.data.tenantId as string,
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
    const pendingItem = {
      async create(args: { data: Record<string, unknown> }) {
        const row: PendingItemRow = {
          id: (args.data.id as string) ?? randomUUID(),
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          lotId: args.data.lotId as string,
          bagId: (args.data.bagId as string) ?? null,
          itemTypeId: args.data.itemTypeId as string,
          kind: args.data.kind as string,
          quantity: args.data.quantity as number,
          resolved: args.data.resolved as boolean,
          resolvedAt: null,
          deletedAt: null,
        };
        db.pendingItems.push(row);
        return { id: row.id };
      },
      async findFirst(args: {
        where: { id?: string; lotId?: string; deletedAt?: null };
      }) {
        const row = db.pendingItems.find(
          (p) =>
            p.tenantId === tenantId &&
            p.deletedAt === null &&
            (args.where.id ? p.id === args.where.id : true) &&
            (args.where.lotId ? p.lotId === args.where.lotId : true),
        );
        return row ? { id: row.id, resolved: row.resolved } : null;
      },
      async findMany(args: { where: { lotId?: string; deletedAt?: null } }) {
        return db.pendingItems
          .filter(
            (p) =>
              p.tenantId === tenantId &&
              p.deletedAt === null &&
              (args.where.lotId ? p.lotId === args.where.lotId : true),
          )
          .map((p) => ({
            id: p.id,
            itemTypeId: p.itemTypeId,
            bagId: p.bagId,
            kind: p.kind,
            quantity: p.quantity,
            resolved: p.resolved,
          }));
      },
      async count(args: {
        where: { lotId?: string; resolved?: boolean; deletedAt?: null };
      }) {
        return db.pendingItems.filter(
          (p) =>
            p.tenantId === tenantId &&
            p.deletedAt === null &&
            (args.where.lotId ? p.lotId === args.where.lotId : true) &&
            (args.where.resolved !== undefined
              ? p.resolved === args.where.resolved
              : true),
        ).length;
      },
      async update(args: {
        where: { id: string };
        data: Record<string, unknown>;
      }) {
        const row = db.pendingItems.find(
          (p) => p.id === args.where.id && p.tenantId === tenantId,
        );
        if (!row) throw new Error('pendingItem not found');
        if (typeof args.data.resolved === 'boolean')
          row.resolved = args.data.resolved;
        if (args.data.resolvedAt) row.resolvedAt = args.data.resolvedAt as Date;
        return { id: row.id };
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
    const lotStatusHistory = {
      async create(args: { data: Record<string, unknown> }) {
        const row: HistoryRow = {
          id: randomUUID(),
          tenantId: args.data.tenantId as string,
          lotId: args.data.lotId as string,
          fromStatus: (args.data.fromStatus as string) ?? null,
          toStatus: args.data.toStatus as string,
          actingUserId: args.data.actingUserId as string,
        };
        db.history.push(row);
        return { id: row.id };
      },
    };
    return {
      lot,
      lotItem,
      countEntry,
      pendingItem,
      signature,
      lotStatusHistory,
    } as unknown as Prisma.TransactionClient;
  }
}

/** Build the real Stage 4 delivery service over a shared in-memory store. */
export function buildStage4Harness(): {
  stage4: Stage4DeliveryService;
  db: Stage4MemDb;
} {
  const db = new Stage4MemDb();
  const context = db.asContextService();
  const tenancy = new TenancyService();
  const rbac = new RbacService();
  const countEntries = new CountEntriesService();
  const stage4 = new Stage4DeliveryService(
    context,
    tenancy,
    rbac,
    countEntries,
  );
  return { stage4, db };
}

/** A Delivery_Boy principal scoped to one client (Stage 4 worker — Req 2.3). */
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
