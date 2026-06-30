import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { AuditAction, type AuditAction as AuditActionValue } from '@bls/shared';
import type { Prisma } from '@prisma/client';
import { AuditService } from '../../src/modules/audit/audit.service';
import {
  ContextService,
  type RequestContext,
} from '../../src/prisma/context.service';
import { TenancyService } from '../../src/modules/tenancy/tenancy.service';
import {
  adminCtx,
  context as dbContext,
  disconnect,
  resetDatabase,
} from './rls-db';

// Feature: bucato-laundry-service, Property 23: Append-only audit on auditable
// actions — For any authentication event, permission-denied event, lot backward
// override, or data modification, an Audit_Log record is appended capturing the
// acting user, action, affected record, and UTC timestamp; any attempt to modify
// or delete an existing Audit_Log record is denied.
// Validates: Requirements 20.1, 20.2

// ── In-memory harness for the "record appended" half ─────────────────────────
//
// Exercises the REAL AuditService.append over an in-memory transaction that
// models the AuditLog insert (as Postgres would), so the property is validated
// against the actual service, not a re-implementation. `createdAt` is stamped at
// insert time (the DB default is `now()` in UTC / timestamptz).

interface AppendedRow {
  tenantId: string;
  actingUserId: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  metadata: unknown;
  createdAt: Date;
}

function buildAuditHarness() {
  const rows: AppendedRow[] = [];

  const contextService = {
    runInContext: <T>(
      _ctx: RequestContext,
      fn: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> => {
      const tx = {
        auditLog: {
          async create(args: { data: Record<string, unknown> }) {
            rows.push({
              tenantId: args.data.tenantId as string,
              actingUserId: (args.data.actingUserId as string | null) ?? null,
              action: args.data.action as string,
              entity: args.data.entity as string,
              entityId: (args.data.entityId as string | null) ?? null,
              metadata: args.data.metadata,
              createdAt: new Date(), // DB default now() — UTC timestamptz
            });
            return { id: randomUUID() };
          },
        },
      } as unknown as Prisma.TransactionClient;
      return fn(tx);
    },
  } as unknown as ContextService;

  const audit = new AuditService(contextService, new TenancyService());
  return { audit, rows };
}

const actionArb: fc.Arbitrary<AuditActionValue> = fc.constantFrom(
  ...(AuditAction.options as AuditActionValue[]),
);

const entityArb = fc.constantFrom('Lot', 'User', 'Client', 'ClientBag', 'Investigation');

const metadataArb = fc.dictionary(
  fc.string({ minLength: 1, maxLength: 8 }),
  fc.oneof(fc.string(), fc.integer(), fc.boolean()),
);

describe('Property 23: append-only audit on auditable actions', () => {
  it('appends exactly one record (acting user, action, affected record, UTC) per auditable action', async () => {
    await fc.assert(
      fc.asyncProperty(
        actionArb,
        fc.uuid(), // tenantId
        fc.uuid(), // actingUserId
        entityArb,
        fc.option(fc.uuid(), { nil: null }), // entityId (may be absent)
        metadataArb,
        async (action, tenantId, actingUserId, entity, entityId, metadata) => {
          const { audit, rows } = buildAuditHarness();
          const before = rows.length;
          const at = Date.now();

          await audit.append(
            { tenantId, role: 'ADMIN', clientScope: [] },
            { actingUserId, action, entity, entityId, metadata },
          );

          // Exactly one record appended.
          expect(rows.length).toBe(before + 1);
          const record = rows[rows.length - 1];

          // Captures the acting user, action, and affected record (Req 20.1).
          expect(record.actingUserId).toBe(actingUserId);
          expect(record.action).toBe(action);
          expect(record.entity).toBe(entity);
          expect(record.entityId).toBe(entityId);
          expect(record.tenantId).toBe(tenantId);

          // Captures a UTC timestamp at/after the moment of the action.
          expect(record.createdAt).toBeInstanceOf(Date);
          expect(record.createdAt.getTime()).toBeGreaterThanOrEqual(at);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ── DB-backed immutability half (Req 20.2) ───────────────────────────────────
//
// Runs under the Postgres-required PBT baseline (consistent with the cross-tenant
// / write-guard / soft-delete isolation properties): it requires DATABASE_URL to
// point at an ephemeral Postgres with the RLS policies AND the append-only
// trigger + revoked UPDATE/DELETE privileges applied (prisma/rls/*.sql). Any
// attempt to UPDATE or DELETE an existing AuditLog row must be denied and leave
// the record unchanged.

describe('Property 23 (DB-backed): AuditLog is immutable — UPDATE/DELETE denied', () => {
  afterAll(async () => {
    await resetDatabase();
    await disconnect();
  });

  it('rejects UPDATE and DELETE of an existing AuditLog row, leaving it unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          'AUTH',
          'PERMISSION_DENIED',
          'OVERRIDE',
          'DATA_CHANGE',
        ) as fc.Arbitrary<AuditActionValue>,
        async (action) => {
          await resetDatabase();
          const tenantId = randomUUID();
          const actingUserId = randomUUID();
          const entityId = randomUUID();

          const created = await dbContext.runInContext(adminCtx(tenantId), (tx) =>
            tx.auditLog.create({
              data: {
                tenantId,
                actingUserId,
                action,
                entity: 'Lot',
                entityId,
                metadata: { reason: 'baseline' },
              },
              select: { id: true },
            }),
          );

          // UPDATE is denied (trigger raises / privilege revoked) — Req 20.2.
          await expect(
            dbContext.runInContext(adminCtx(tenantId), (tx) =>
              tx.auditLog.update({
                where: { id: created.id },
                data: { action: 'DATA_CHANGE' },
              }),
            ),
          ).rejects.toBeDefined();

          // DELETE is denied — Req 20.2.
          await expect(
            dbContext.runInContext(adminCtx(tenantId), (tx) =>
              tx.auditLog.delete({ where: { id: created.id } }),
            ),
          ).rejects.toBeDefined();

          // The record is unchanged and still present.
          const after = await dbContext.runInContext(adminCtx(tenantId), (tx) =>
            tx.auditLog.findUnique({
              where: { id: created.id },
              select: { id: true, action: true },
            }),
          );
          expect(after?.id).toBe(created.id);
          expect(after?.action).toBe(action);
        },
      ),
      { numRuns: 25 },
    );
  }, 300_000);
});
