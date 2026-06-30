import fc from 'fast-check';
import { datasetArb } from './generators';
import {
  adminCtx,
  context,
  disconnect,
  materialize,
  prisma,
  resetDatabase,
} from './rls-db';

// Feature: bucato-laundry-service, Property 5: Soft-delete invisibility with
// retention — For any set of records with an arbitrary subset marked with a
// non-null deletedAt, application read operations return exactly the non-deleted
// records while the deleted records remain present in underlying storage.
// Validates: Requirements 3.6

describe('Property 5: soft-delete invisibility with retention', () => {
  afterAll(async () => {
    await resetDatabase();
    await disconnect();
  });

  it('reads exclude soft-deleted rows while storage retains them', async () => {
    await fc.assert(
      fc.asyncProperty(datasetArb, async (spec) => {
        const mat = await materialize(spec);
        const t0 = mat.tenants[0];

        const expectedLive = new Set<string>();
        let expectedDeleted = 0;
        for (const c of t0.clients) {
          for (const lot of c.lots) {
            if (lot.deleted) expectedDeleted += 1;
            else expectedLive.add(lot.id);
          }
        }

        // ── Application reads (soft-delete middleware) exclude deletedAt rows ─
        const visibleLots = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
          tx.lot.findMany(),
        );
        expect(new Set(visibleLots.map((l) => l.id))).toEqual(expectedLive);
        for (const lot of visibleLots) expect(lot.deletedAt).toBeNull();

        // findUnique is rewritten to findFirst + deletedAt:null by the middleware,
        // so a soft-deleted row is invisible even by primary key.
        const deletedLot = t0.clients
          .flatMap((c) => c.lots)
          .find((l) => l.deleted);
        if (deletedLot) {
          const byId = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
            tx.lot.findUnique({ where: { id: deletedLot.id } }),
          );
          expect(byId).toBeNull();
        }

        // ── Storage RETAINS the deleted rows (explicit deletedAt filter / raw) ─
        const totalInStorage = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
          // explicit non-null deletedAt overrides the middleware default
          tx.lot.findMany({ where: { deletedAt: { not: null } } }),
        );
        expect(totalInStorage.length).toBe(expectedDeleted);

        // Raw count (bypasses the read middleware, still RLS tenant-scoped)
        // confirms the deleted rows physically exist.
        const rawTotal = await context.runInContext(adminCtx(t0.tenantId), (tx) =>
          tx.$queryRaw<{ count: bigint }[]>`SELECT count(*)::bigint AS count FROM "Lot"`,
        );
        expect(Number(rawTotal[0].count)).toBe(expectedLive.size + expectedDeleted);
      }),
      { numRuns: 100 },
    );
  }, 300_000);

  // Keep a reference so the imported prisma client is initialised in this file's
  // module scope (the harness shares one client across specs).
  void prisma;
});
