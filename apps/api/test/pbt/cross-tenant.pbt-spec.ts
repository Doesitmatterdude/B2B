import fc from 'fast-check';
import { datasetArb } from './generators';
import {
  adminCtx,
  context,
  disconnect,
  materialize,
  resetDatabase,
  workerCtx,
  type MatClient,
  type MatLot,
} from './rls-db';

// Feature: bucato-laundry-service, Property 1: Cross-client and cross-tenant
// non-leakage — For any set of records spanning two or more operator tenants and
// two or more clients, and for any authenticated request context: a Worker
// context returns only records whose tenantId equals the context tenant AND whose
// clientId is within the worker's authorized client scope; an Admin context
// returns records across all clients of its tenant but never any record of a
// different operator tenant. This holds for every query shape — single-record,
// list, bulk, aggregate, or multi-table join — and any attempt to read, modify,
// or delete an out-of-scope record is denied with the targeted record left
// unchanged.
// Validates: Requirements 3.3, 3.4, 3.5, 3.9

const firstLiveLot = (c: MatClient): MatLot | undefined =>
  c.lots.find((l) => !l.deleted);

const liveLotIds = (c: MatClient): Set<string> =>
  new Set(c.lots.filter((l) => !l.deleted).map((l) => l.id));

describe('Property 1: cross-client and cross-tenant non-leakage', () => {
  afterAll(async () => {
    await resetDatabase();
    await disconnect();
  });

  it('worker stays in client scope; admin spans clients but never tenants', async () => {
    await fc.assert(
      fc.asyncProperty(datasetArb, async (spec) => {
        const mat = await materialize(spec);
        const t0 = mat.tenants[0];
        const otherTenant = mat.tenants[1];
        const c0 = t0.clients[0];
        const c1 = t0.clients[1];

        // ── Worker: list query confined to its client scope ──────────────────
        const workerLots = await context.runInContext(
          workerCtx(t0.tenantId, [c0.clientId]),
          (tx) => tx.lot.findMany(),
        );
        for (const lot of workerLots) {
          expect(lot.tenantId).toBe(t0.tenantId);
          expect(lot.clientId).toBe(c0.clientId);
        }
        expect(new Set(workerLots.map((l) => l.id))).toEqual(liveLotIds(c0));

        // ── Worker: join query (lot -> items) never leaks other clients ──────
        const workerItems = await context.runInContext(
          workerCtx(t0.tenantId, [c0.clientId]),
          (tx) => tx.lotItem.findMany({ include: { lot: true } }),
        );
        for (const li of workerItems) {
          expect(li.clientId).toBe(c0.clientId);
          expect(li.lot.clientId).toBe(c0.clientId);
        }

        // ── Worker: single-record read of an out-of-scope client -> null ─────
        const c1Lot = firstLiveLot(c1);
        if (c1Lot) {
          const leaked = await context.runInContext(
            workerCtx(t0.tenantId, [c0.clientId]),
            (tx) => tx.lot.findFirst({ where: { id: c1Lot.id } }),
          );
          expect(leaked).toBeNull();
        }

        // ── Admin: list spans ALL clients of its tenant, none of others ──────
        const adminLots = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
          tx.lot.findMany(),
        );
        const expectedAdmin = new Set<string>();
        for (const c of t0.clients) for (const id of liveLotIds(c)) expectedAdmin.add(id);
        expect(new Set(adminLots.map((l) => l.id))).toEqual(expectedAdmin);
        for (const lot of adminLots) expect(lot.tenantId).toBe(t0.tenantId);

        // ── Admin: aggregate (count) matches visible set ─────────────────────
        const adminCount = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
          tx.lot.count(),
        );
        expect(adminCount).toBe(expectedAdmin.size);

        // ── Cross-tenant: admin of t0 cannot read another tenant's lot ───────
        const otherLot = otherTenant.clients
          .map(firstLiveLot)
          .find((l): l is MatLot => Boolean(l));
        if (otherLot) {
          const crossed = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
            tx.lot.findFirst({ where: { id: otherLot.id } }),
          );
          expect(crossed).toBeNull();
        }

        // ── Out-of-scope MODIFY denied, target unchanged (Req 3.5) ───────────
        if (c1Lot) {
          const updated = await context.runInContext(
            workerCtx(t0.tenantId, [c0.clientId]),
            (tx) =>
              tx.lot.updateMany({ where: { id: c1Lot.id }, data: { blocked: true } }),
          );
          expect(updated.count).toBe(0);
          const after = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
            tx.lot.findFirst({ where: { id: c1Lot.id } }),
          );
          expect(after?.blocked).toBe(false);

          // ── Out-of-scope DELETE denied, target unchanged ──────────────────
          const deleted = await context.runInContext(
            workerCtx(t0.tenantId, [c0.clientId]),
            (tx) => tx.lot.deleteMany({ where: { id: c1Lot.id } }),
          );
          expect(deleted.count).toBe(0);
          const stillThere = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
            tx.lot.findFirst({ where: { id: c1Lot.id } }),
          );
          expect(stillThere?.id).toBe(c1Lot.id);
        }
      }),
      { numRuns: 100 },
    );
  }, 300_000);
});
