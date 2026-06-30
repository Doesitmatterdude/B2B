import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  ContextService,
  type ContextRole,
  type RequestContext,
} from '../../src/prisma/context.service';
import type { DatasetSpec } from './generators';

/**
 * Ephemeral-Postgres harness for the two-axis isolation property tests
 * (Property 1, 4, 5). It wraps the real {@link PrismaService} (with the
 * soft-delete read middleware) and {@link ContextService} (the role-aware RLS
 * transaction wrapper), so the tests exercise exactly the production isolation
 * machinery against a live database with RLS enabled.
 *
 * Requires DATABASE_URL to point at a disposable Postgres whose connection role
 * is a NON-superuser (FORCE ROW LEVEL SECURITY does not constrain superusers).
 */

export const prisma = new PrismaService();
export const context = new ContextService(prisma);

/** All table names in FK-safe truncation order (children first not required for TRUNCATE CASCADE). */
const ALL_TABLES = [
  'CountEntry',
  'LotItem',
  'LotStatusHistory',
  'Signature',
  'Discrepancy',
  'Defect',
  'PendingItem',
  'InvestigationEvent',
  'Investigation',
  'MediaFile',
  'Lot',
  'ClientItemColumn',
  'ClientSchedule',
  'ClientBag',
  'RateCard',
  'Complaint',
  'Client',
  'ItemTypeCatalog',
  'User',
  'Notification',
  'AuditLog',
  'AnalyticsDailyRollup',
  'Machine',
  'Outbox',
  'Setting',
];

/** Build an Admin request context for a tenant. */
export function adminCtx(tenantId: string): RequestContext {
  return { tenantId, role: 'ADMIN' };
}

/** Build a Worker request context for a tenant + authorized client scope. */
export function workerCtx(
  tenantId: string,
  clientScope: string[],
  role: ContextRole = 'TAGGER',
): RequestContext {
  return { tenantId, role, clientScope };
}

/** TRUNCATE every table (RLS does not constrain TRUNCATE; runs as table owner). */
export async function resetDatabase(): Promise<void> {
  const list = ALL_TABLES.map((t) => `"${t}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}

// ── Materialized dataset (concrete uuids minted at insert) ───────────────────

export interface MatLot {
  id: string;
  tenantId: string;
  clientId: string;
  deleted: boolean;
  lotItemIds: string[];
}
export interface MatClient {
  clientId: string;
  tenantId: string;
  clientType: string;
  lots: MatLot[];
}
export interface MatTenant {
  tenantId: string;
  adminUserId: string;
  itemTypeIds: string[];
  clients: MatClient[];
}
export interface MatDataset {
  tenants: MatTenant[];
}

/**
 * Insert a {@link DatasetSpec} into the database using ADMIN context per tenant
 * (the only role allowed to create across all of a tenant's clients). Returns a
 * fully materialized structure with the minted uuids for assertions.
 */
export async function materialize(spec: DatasetSpec): Promise<MatDataset> {
  await resetDatabase();
  const tenants: MatTenant[] = [];

  for (const tenantSpec of spec.tenants) {
    const tenantId = randomUUID();
    const ctx = adminCtx(tenantId);

    const mat: MatTenant = {
      tenantId,
      adminUserId: '',
      itemTypeIds: [],
      clients: [],
    };

    // Pre-mint ids and build batches so each tenant is inserted with a small,
    // fixed number of round-trips (createMany) — keeps 100+ PBT runs fast.
    const adminUserId = randomUUID();
    mat.adminUserId = adminUserId;
    mat.itemTypeIds = Array.from({ length: 6 }, () => randomUUID());

    const clientRows: any[] = [];
    const lotRows: any[] = [];
    const lotItemRows: any[] = [];

    for (const clientSpec of tenantSpec.clients) {
      const clientId = randomUUID();
      clientRows.push({
        id: clientId,
        tenantId,
        clientId,
        name: `client-${clientId}`,
        clientType: clientSpec.clientType,
      });

      const matClient: MatClient = {
        clientId,
        tenantId,
        clientType: clientSpec.clientType,
        lots: [],
      };

      for (const lotSpec of clientSpec.lots) {
        const lotId = randomUUID();
        const deletedAt = lotSpec.deleted ? new Date() : null;
        lotRows.push({
          id: lotId,
          tenantId,
          clientId,
          idempotencyKey: randomUUID(),
          deletedAt,
        });

        const lotItemIds: string[] = [];
        for (let idx = 0; idx < lotSpec.items.length; idx++) {
          const lotItemId = randomUUID();
          lotItemRows.push({
            id: lotItemId,
            tenantId,
            clientId,
            lotId,
            itemTypeId: mat.itemTypeIds[idx % mat.itemTypeIds.length],
            stage1Count: lotSpec.items[idx],
            deletedAt,
          });
          lotItemIds.push(lotItemId);
        }

        matClient.lots.push({
          id: lotId,
          tenantId,
          clientId,
          deleted: lotSpec.deleted,
          lotItemIds,
        });
      }

      mat.clients.push(matClient);
    }

    await context.runInContext(ctx, async (tx) => {
      await tx.user.create({
        data: {
          id: adminUserId,
          tenantId,
          role: 'ADMIN',
          name: 'admin',
          email: `admin-${tenantId}@t.example`,
        },
      });
      await tx.itemTypeCatalog.createMany({
        data: mat.itemTypeIds.map((id, i) => ({ id, tenantId, name: `item-${i}` })),
      });
      await tx.client.createMany({ data: clientRows });
      await tx.lot.createMany({ data: lotRows });
      await tx.lotItem.createMany({ data: lotItemRows });
    });

    tenants.push(mat);
  }

  return { tenants };
}

export async function disconnect(): Promise<void> {
  await prisma.$disconnect();
}
