import { randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import {
  ContextService,
  type RequestContext,
} from '../../src/prisma/context.service';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import { RbacService } from '../../src/modules/rbac/rbac.service';
import { TenancyService } from '../../src/modules/tenancy/tenancy.service';
import { CountEntriesService } from '../../src/modules/counts/count-entries.service';
import { Stage3PackingService } from '../../src/modules/counts/stage3-packing.service';
import { ReconciliationService } from '../../src/modules/reconciliation/reconciliation.service';
import { SettingsService } from '../../src/modules/settings/settings.service';
import { OutboxService } from '../../src/modules/outbox/outbox.service';

/**
 * In-memory harness for the Stage 3 packing + reconciliation property/unit tests
 * (Property 8 neighbourhood + Property 9). It exercises the REAL
 * {@link Stage3PackingService}, {@link ReconciliationService},
 * {@link SettingsService}, {@link CountEntriesService}, and {@link OutboxService}
 * wired with a real {@link EventEmitter2}; only the persistence boundary is
 * replaced by a deterministic in-memory store that models tenant-scoped
 * reads/writes (as Postgres RLS would). Mirrors `stage2-mem.ts`.
 */

interface LotRow {
  id: string;
  tenantId: string;
  clientId: string;
  clientType: string;
  status: string;
  blocked: boolean;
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
  stage2Count: number | null;
  stage3Count: number | null;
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
interface DiscrepancyRow {
  id: string;
  tenantId: string;
  lotId: string;
  itemTypeId: string;
  stage: string;
  kind: string;
  quantity: number;
}
interface DefectRow {
  id: string;
  tenantId: string;
  lotId: string;
  itemTypeId: string;
  kind: string;
  mediaFileId: string;
}
interface HistoryRow {
  id: string;
  tenantId: string;
  lotId: string;
  fromStatus: string | null;
  toStatus: string;
}
interface OutboxRow {
  id: string;
  tenantId: string;
  type: string;
  status: string;
}
interface InvestigationRow {
  id: string;
  tenantId: string;
  clientId: string;
  lotId: string;
  itemTypeId: string;
  shortfallQty: number;
  originStage: string;
  status: string;
}
interface SettingRow {
  id: string;
  tenantId: string;
  clientId: string | null;
  key: string;
  valueInt: number | null;
}

class UniqueViolation extends Error {
  readonly code = 'P2002';
  constructor(target: string) {
    super(`Unique constraint failed on the fields: (${target})`);
    this.name = 'PrismaClientKnownRequestError';
  }
}

export class Stage3MemDb {
  readonly lots: LotRow[] = [];
  readonly lotItems: LotItemRow[] = [];
  readonly countEntries: CountEntryRow[] = [];
  readonly discrepancies: DiscrepancyRow[] = [];
  readonly defects: DefectRow[] = [];
  readonly history: HistoryRow[] = [];
  readonly outbox: OutboxRow[] = [];
  readonly investigations: InvestigationRow[] = [];
  readonly settings: SettingRow[] = [];

  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  /** Seed a tenant-wide default SHORTFALL_THRESHOLD setting (Req 10.6). */
  seedThreshold(tenantId: string, value: number): void {
    this.settings.push({
      id: randomUUID(),
      tenantId,
      clientId: null,
      key: 'SHORTFALL_THRESHOLD',
      valueInt: value,
    });
  }

  /**
   * Seed an IRONED lot with items carrying Stage 1 + Stage 2 counts (and
   * non-superseded STAGE_1/STAGE_2 entries so the workflow machine treats both
   * as complete) — the precondition for a Stage 3 packing count.
   */
  seedIronedLot(opts: {
    tenantId: string;
    clientId: string;
    clientType?: string;
    items: {
      itemTypeId: string;
      bagId: string | null;
      stage1: number;
      stage2: number;
    }[];
  }): string {
    const lotId = randomUUID();
    this.lots.push({
      id: lotId,
      tenantId: opts.tenantId,
      clientId: opts.clientId,
      clientType: opts.clientType ?? 'HOSTEL',
      status: 'IRONED',
      blocked: false,
      version: 0,
      stage1At: new Date(),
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
        stage3Count: null,
        version: 0,
        deletedAt: null,
      });
      for (const [stage, quantity] of [
        ['STAGE_1', item.stage1],
        ['STAGE_2', item.stage2],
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

  investigationsForLot(lotId: string): InvestigationRow[] {
    return this.investigations.filter((i) => i.lotId === lotId);
  }

  private itemsFor(lotId: string, tenantId: string) {
    return this.lotItems.filter(
      (i) => i.lotId === lotId && i.tenantId === tenantId && i.deletedAt === null,
    );
  }

  private lotPayload(row: LotRow) {
    return {
      id: row.id,
      clientId: row.clientId,
      status: row.status,
      blocked: row.blocked,
      version: row.version,
      stage1At: row.stage1At,
      client: { clientType: row.clientType },
      items: this.itemsFor(row.id, row.tenantId).map((i) => ({
        id: i.id,
        itemTypeId: i.itemTypeId,
        bagId: i.bagId,
        stage1Count: i.stage1Count,
        stage2Count: i.stage2Count,
        stage3Count: i.stage3Count,
      })),
    };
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
        return row ? db.lotPayload(row) : null;
      },
      async findMany(args?: { where?: { status?: string } }) {
        return db.lots
          .filter(
            (l) =>
              l.tenantId === tenantId &&
              l.deletedAt === null &&
              (!args?.where?.status || l.status === args.where.status),
          )
          .map((l) => db.lotPayload(l));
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
        if (typeof args.data.blocked === 'boolean') row.blocked = args.data.blocked;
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
        if (typeof args.data.stage3Count === 'number') {
          row.stage3Count = args.data.stage3Count;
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
          throw new UniqueViolation('tenantId,idempotencyKey');
        }
        const row: CountEntryRow = {
          id: args.data.id as string,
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
    const discrepancy = {
      async create(args: { data: Record<string, unknown> }) {
        const row: DiscrepancyRow = {
          id: randomUUID(),
          tenantId: args.data.tenantId as string,
          lotId: args.data.lotId as string,
          itemTypeId: args.data.itemTypeId as string,
          stage: args.data.stage as string,
          kind: args.data.kind as string,
          quantity: args.data.quantity as number,
        };
        db.discrepancies.push(row);
        return { id: row.id };
      },
    };
    const defect = {
      async create(args: { data: Record<string, unknown> }) {
        const row: DefectRow = {
          id: randomUUID(),
          tenantId: args.data.tenantId as string,
          lotId: args.data.lotId as string,
          itemTypeId: args.data.itemTypeId as string,
          kind: args.data.kind as string,
          mediaFileId: args.data.mediaFileId as string,
        };
        db.defects.push(row);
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
        };
        db.history.push(row);
        return { id: row.id };
      },
    };
    const outbox = {
      async create(args: { data: Record<string, unknown> }) {
        const row: OutboxRow = {
          id: randomUUID(),
          tenantId: args.data.tenantId as string,
          type: args.data.type as string,
          status: (args.data.status as string) ?? 'PENDING',
        };
        db.outbox.push(row);
        return { id: row.id };
      },
    };
    const investigation = {
      async findFirst(args: {
        where: { lotId?: string; originStage?: string };
      }) {
        const row = db.investigations.find(
          (i) =>
            i.tenantId === tenantId &&
            i.lotId === args.where.lotId &&
            (!args.where.originStage || i.originStage === args.where.originStage),
        );
        return row ? { id: row.id } : null;
      },
      async create(args: { data: Record<string, unknown> }) {
        const row: InvestigationRow = {
          id: (args.data.id as string) ?? randomUUID(),
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          lotId: args.data.lotId as string,
          itemTypeId: args.data.itemTypeId as string,
          shortfallQty: args.data.shortfallQty as number,
          originStage: args.data.originStage as string,
          status: (args.data.status as string) ?? 'OPEN',
        };
        db.investigations.push(row);
        return { id: row.id };
      },
    };
    const setting = {
      async findFirst(args: {
        where: { key: string; clientId: string | null };
      }) {
        const row = db.settings.find(
          (s) =>
            s.tenantId === tenantId &&
            s.key === args.where.key &&
            s.clientId === (args.where.clientId ?? null),
        );
        return row ? { valueInt: row.valueInt } : null;
      },
    };
    return {
      lot,
      lotItem,
      countEntry,
      discrepancy,
      defect,
      lotStatusHistory,
      outbox,
      investigation,
      setting,
    } as unknown as Prisma.TransactionClient;
  }
}

/** Build the real Stage 3 packing service over a shared in-memory store. */
export function buildStage3Harness(): {
  stage3: Stage3PackingService;
  db: Stage3MemDb;
} {
  const db = new Stage3MemDb();
  const context = db.asContextService();
  const tenancy = new TenancyService();
  const rbac = new RbacService();
  const outbox = new OutboxService();
  const settings = new SettingsService(context, tenancy, rbac);
  const reconciliation = new ReconciliationService(settings, outbox);
  const stage3 = new Stage3PackingService(
    context,
    tenancy,
    rbac,
    new CountEntriesService(),
    reconciliation,
    outbox,
    new EventEmitter2(),
  );
  return { stage3, db };
}

/** A Packer principal scoped to one client (Stage 3 worker — Req 2.5). */
export function packerPrincipal(
  tenantId: string,
  clientId: string,
): AuthPrincipal {
  return {
    userId: randomUUID(),
    tenantId,
    role: 'PACKER',
    clientScope: [clientId],
  };
}
