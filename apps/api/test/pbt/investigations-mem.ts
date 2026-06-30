import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { InvestigationStatusValue } from '@bls/shared';
import {
  ContextService,
  type RequestContext,
} from '../../src/prisma/context.service';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import { TenancyService } from '../../src/modules/tenancy/tenancy.service';
import { InvestigationsService } from '../../src/modules/investigations/investigations.service';

/**
 * In-memory harness for the Investigations case-lifecycle service. Exercises the
 * REAL {@link InvestigationsService} (and the pure investigation state machine);
 * only the persistence boundary is replaced by a deterministic in-memory store.
 * Mirrors `stage3-mem.ts` / `stage4-mem.ts`.
 */

interface InvestigationRow {
  id: string;
  tenantId: string;
  lotId: string;
  clientId: string;
  itemTypeId: string;
  shortfallQty: number;
  originStage: string;
  responsibleUserId: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}
interface InvestigationEventRow {
  id: string;
  tenantId: string;
  clientId: string;
  investigationId: string;
  fromStatus: string | null;
  toStatus: string;
  actingAdminId: string;
  note: string | null;
  createdAt: Date;
}

export class InvestigationsMemDb {
  readonly investigations: InvestigationRow[] = [];
  readonly events: InvestigationEventRow[] = [];

  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  /** Seed an investigation case in a given status. */
  seedInvestigation(opts: {
    tenantId: string;
    clientId: string;
    status: InvestigationStatusValue;
    shortfallQty?: number;
  }): string {
    const id = randomUUID();
    const now = new Date();
    this.investigations.push({
      id,
      tenantId: opts.tenantId,
      lotId: randomUUID(),
      clientId: opts.clientId,
      itemTypeId: randomUUID(),
      shortfallQty: opts.shortfallQty ?? 3,
      originStage: 'STAGE_3',
      responsibleUserId: null,
      status: opts.status,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    return id;
  }

  byId(id: string): InvestigationRow | undefined {
    return this.investigations.find((i) => i.id === id);
  }

  eventsFor(investigationId: string): InvestigationEventRow[] {
    return this.events.filter((e) => e.investigationId === investigationId);
  }

  private txForTenant(tenantId: string): Prisma.TransactionClient {
    const db = this;
    const investigation = {
      async findUnique(args: {
        where: { id: string };
        select?: { events?: unknown };
      }) {
        const row = db.investigations.find(
          (i) => i.id === args.where.id && i.tenantId === tenantId,
        );
        if (!row) return null;
        const base = {
          id: row.id,
          lotId: row.lotId,
          clientId: row.clientId,
          itemTypeId: row.itemTypeId,
          shortfallQty: row.shortfallQty,
          originStage: row.originStage,
          responsibleUserId: row.responsibleUserId,
          status: row.status,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          deletedAt: row.deletedAt,
        };
        if (args.select?.events) {
          return {
            ...base,
            events: db
              .eventsFor(row.id)
              .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
              .map((e) => ({
                id: e.id,
                fromStatus: e.fromStatus,
                toStatus: e.toStatus,
                actingAdminId: e.actingAdminId,
                note: e.note,
                createdAt: e.createdAt,
              })),
          };
        }
        return base;
      },
      async findMany() {
        return db.investigations
          .filter((i) => i.tenantId === tenantId && i.deletedAt === null)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((row) => ({ ...row }));
      },
      async create(args: { data: Record<string, unknown> }) {
        const now = new Date();
        const row: InvestigationRow = {
          id: (args.data.id as string) ?? randomUUID(),
          tenantId: args.data.tenantId as string,
          lotId: args.data.lotId as string,
          clientId: args.data.clientId as string,
          itemTypeId: args.data.itemTypeId as string,
          shortfallQty: args.data.shortfallQty as number,
          originStage: args.data.originStage as string,
          responsibleUserId: (args.data.responsibleUserId as string) ?? null,
          status: (args.data.status as string) ?? 'OPEN',
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        };
        db.investigations.push(row);
        return { ...row };
      },
      async update(args: {
        where: { id: string };
        data: Record<string, unknown>;
      }) {
        const row = db.investigations.find(
          (i) => i.id === args.where.id && i.tenantId === tenantId,
        );
        if (!row) throw new Error('investigation not found');
        if (typeof args.data.status === 'string') row.status = args.data.status;
        row.updatedAt = new Date();
        return { ...row };
      },
    };
    const investigationEvent = {
      async create(args: { data: Record<string, unknown> }) {
        const row: InvestigationEventRow = {
          id: (args.data.id as string) ?? randomUUID(),
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          investigationId: args.data.investigationId as string,
          fromStatus: (args.data.fromStatus as string) ?? null,
          toStatus: args.data.toStatus as string,
          actingAdminId: args.data.actingAdminId as string,
          note: (args.data.note as string) ?? null,
          createdAt: new Date(),
        };
        db.events.push(row);
        return { id: row.id };
      },
    };
    return {
      investigation,
      investigationEvent,
    } as unknown as Prisma.TransactionClient;
  }
}

/** Build the real Investigations service over a shared in-memory store. */
export function buildInvestigationsHarness(): {
  investigations: InvestigationsService;
  db: InvestigationsMemDb;
} {
  const db = new InvestigationsMemDb();
  const context = db.asContextService();
  const tenancy = new TenancyService();
  const investigations = new InvestigationsService(context, tenancy);
  return { investigations, db };
}

/** An Admin principal for the tenant (the only role permitted — Req 14.6). */
export function adminPrincipal(tenantId: string): AuthPrincipal {
  return { userId: randomUUID(), tenantId, role: 'ADMIN', clientScope: [] };
}

/** A non-Admin (worker) principal scoped to a client (Req 14.6 rejection). */
export function workerPrincipal(
  tenantId: string,
  clientId: string,
): AuthPrincipal {
  return {
    userId: randomUUID(),
    tenantId,
    role: 'TAGGER',
    clientScope: [clientId],
  };
}
