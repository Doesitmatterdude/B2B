import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  ContextService,
  type RequestContext,
} from '../../src/prisma/context.service';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';
import { RbacService } from '../../src/modules/rbac/rbac.service';
import { TenancyService } from '../../src/modules/tenancy/tenancy.service';
import { ComplaintsService } from '../../src/modules/complaints/complaints.service';

/**
 * In-memory harness for the Complaints management service. Exercises the REAL
 * {@link ComplaintsService}; only the persistence boundary is replaced by a
 * deterministic in-memory store. Mirrors the other `*-mem.ts` harnesses.
 */

interface ComplaintRow {
  id: string;
  tenantId: string;
  clientId: string;
  type: string;
  status: string;
  detail: string | null;
  actingAdminId: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

export class ComplaintsMemDb {
  readonly complaints: ComplaintRow[] = [];

  asContextService(): ContextService {
    const runInContext = <T>(
      ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => fn(this.txForTenant(ctx.tenantId));
    return { runInContext } as unknown as ContextService;
  }

  byId(id: string): ComplaintRow | undefined {
    return this.complaints.find((c) => c.id === id);
  }

  private txForTenant(tenantId: string): Prisma.TransactionClient {
    const db = this;
    const complaint = {
      async create(args: { data: Record<string, unknown> }) {
        const now = new Date();
        const row: ComplaintRow = {
          id: (args.data.id as string) ?? randomUUID(),
          tenantId: args.data.tenantId as string,
          clientId: args.data.clientId as string,
          type: args.data.type as string,
          status: (args.data.status as string) ?? 'OPEN',
          detail: (args.data.detail as string) ?? null,
          actingAdminId: (args.data.actingAdminId as string) ?? null,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        };
        db.complaints.push(row);
        return { ...row };
      },
      async findMany() {
        return db.complaints
          .filter((c) => c.tenantId === tenantId && c.deletedAt === null)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((c) => ({ ...c }));
      },
      async findUnique(args: { where: { id: string } }) {
        const row = db.complaints.find(
          (c) => c.id === args.where.id && c.tenantId === tenantId,
        );
        return row ? { ...row } : null;
      },
      async update(args: {
        where: { id: string };
        data: Record<string, unknown>;
      }) {
        const row = db.complaints.find(
          (c) => c.id === args.where.id && c.tenantId === tenantId,
        );
        if (!row) throw new Error('complaint not found');
        if (typeof args.data.status === 'string') row.status = args.data.status;
        if (typeof args.data.actingAdminId === 'string') {
          row.actingAdminId = args.data.actingAdminId;
        }
        // Simulate Prisma @updatedAt: always advance the timestamp.
        row.updatedAt = new Date(row.updatedAt.getTime() + 1);
        return { ...row };
      },
    };
    return { complaint } as unknown as Prisma.TransactionClient;
  }
}

/** Build the real Complaints service over a shared in-memory store. */
export function buildComplaintsHarness(): {
  complaints: ComplaintsService;
  db: ComplaintsMemDb;
} {
  const db = new ComplaintsMemDb();
  const context = db.asContextService();
  const tenancy = new TenancyService();
  const rbac = new RbacService();
  const complaints = new ComplaintsService(context, tenancy, rbac);
  return { complaints, db };
}

/** An Admin principal for the tenant (the only role permitted — Req 2.6). */
export function adminPrincipal(tenantId: string): AuthPrincipal {
  return { userId: randomUUID(), tenantId, role: 'ADMIN', clientScope: [] };
}
