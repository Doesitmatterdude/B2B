import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { datasetArb } from './generators';
import {
  adminCtx,
  context,
  disconnect,
  materialize,
  resetDatabase,
  workerCtx,
  type MatLot,
} from './rls-db';

// Feature: bucato-laundry-service, Property 4: Tenant and client write-guard —
// For any write operation that attempts to set or change a record's tenantId or
// clientId to a value outside the authenticated context (a different operator
// tenant, or a client outside a worker's authorized scope), the operation is
// rejected and any existing record is left unchanged.
// Validates: Requirements 3.8

const firstLiveLot = (lots: MatLot[]): MatLot | undefined =>
  lots.find((l) => !l.deleted);

describe('Property 4: tenant and client write-guard', () => {
  afterAll(async () => {
    await resetDatabase();
    await disconnect();
  });

  it('rejects writes setting tenantId/clientId outside the authorized context', async () => {
    await fc.assert(
      fc.asyncProperty(datasetArb, async (spec) => {
        const mat = await materialize(spec);
        const t0 = mat.tenants[0];
        const otherTenant = mat.tenants[1];
        const c0 = t0.clients[0];
        const c1 = t0.clients[1];
        const otherClient = otherTenant.clients[0];

        const countLots = (tenantId: string) =>
          context.runInContext(adminCtx(tenantId), (tx) => tx.lot.count());

        const before = await countLots(t0.tenantId);

        // ── Worker INSERT into an out-of-scope client is rejected (WITH CHECK) ─
        await expect(
          context.runInContext(workerCtx(t0.tenantId, [c0.clientId]), (tx) =>
            tx.lot.create({
              data: {
                id: randomUUID(),
                tenantId: t0.tenantId,
                clientId: c1.clientId, // outside worker scope
                idempotencyKey: randomUUID(),
              },
            }),
          ),
        ).rejects.toThrow();

        // No new row was created for the tenant.
        expect(await countLots(t0.tenantId)).toBe(before);

        // ── Admin INSERT for a FOREIGN tenant is rejected ────────────────────
        await expect(
          context.runInContext(adminCtx(t0.tenantId), (tx) =>
            tx.lot.create({
              data: {
                id: randomUUID(),
                tenantId: otherTenant.tenantId, // foreign tenant
                clientId: otherClient.clientId,
                idempotencyKey: randomUUID(),
              },
            }),
          ),
        ).rejects.toThrow();

        // ── Worker UPDATE moving a row's clientId out of scope is rejected ───
        const lot = firstLiveLot(c0.lots);
        if (lot) {
          await expect(
            context.runInContext(workerCtx(t0.tenantId, [c0.clientId]), (tx) =>
              tx.lot.update({
                where: { id: lot.id },
                data: { clientId: c1.clientId }, // re-scope to a foreign client
              }),
            ),
          ).rejects.toThrow();

          // Row unchanged (still scoped to c0).
          const after = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
            tx.lot.findFirst({ where: { id: lot.id } }),
          );
          expect(after?.clientId).toBe(c0.clientId);
          expect(after?.tenantId).toBe(t0.tenantId);

          // ── Admin UPDATE moving a row to a foreign tenant is rejected ──────
          await expect(
            context.runInContext(adminCtx(t0.tenantId), (tx) =>
              tx.lot.update({
                where: { id: lot.id },
                data: { tenantId: otherTenant.tenantId },
              }),
            ),
          ).rejects.toThrow();

          const after2 = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
            tx.lot.findFirst({ where: { id: lot.id } }),
          );
          expect(after2?.tenantId).toBe(t0.tenantId);
        }
      }),
      { numRuns: 100 },
    );
  }, 300_000);
});
