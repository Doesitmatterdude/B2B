import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { adminPrincipal, buildBagsService } from './bags-mem';

// Feature: bucato-laundry-service, Property 18: Bag totals aggregation —
// For any set of per-bag recorded counts for a Client, the per-client total
// equals the sum of all per-bag totals across both Active and Inactive Bags.
// Validates: Requirements 7.8

/**
 * A bag with a status and a list of per-item Stage 1 counts recorded against it.
 * Generating both ACTIVE and INACTIVE bags (and bags with no counts yet)
 * exercises the requirement that the per-client total spans both statuses and
 * that empty bags contribute zero.
 */
const bagWithCountsArb = fc.record({
  status: fc.constantFrom<'ACTIVE' | 'INACTIVE'>('ACTIVE', 'INACTIVE'),
  counts: fc.array(fc.integer({ min: 0, max: 9_999 }), { minLength: 0, maxLength: 6 }),
});

const clientBagsArb = fc.array(bagWithCountsArb, { minLength: 1, maxLength: 8 });

describe('Property 18: bag totals aggregation', () => {
  it('per-client total equals the sum of all per-bag totals (Active + Inactive)', async () => {
    await fc.assert(
      fc.asyncProperty(clientBagsArb, async (specs) => {
        const { service, db } = buildBagsService();
        const tenantId = randomUUID();
        const principal = adminPrincipal(tenantId);
        const clientId = db.seedClient(tenantId, 'PG');

        // Seed bags (both statuses) and their recorded Stage 1 counts.
        const expectedByBag = new Map<string, number>();
        for (const spec of specs) {
          const bagId = db.seedBag(
            tenantId,
            clientId,
            spec.status,
            `TAG-${randomUUID()}`,
          );
          for (const c of spec.counts) {
            db.seedLotItem(tenantId, clientId, bagId, c);
          }
          expectedByBag.set(bagId, spec.counts.reduce((a, b) => a + b, 0));
        }

        const totals = await service.bagTotals(principal, clientId);

        // Every Active AND Inactive bag is present with the correct per-bag total.
        expect(totals.bags).toHaveLength(specs.length);
        for (const bag of totals.bags) {
          expect(bag.total).toBe(expectedByBag.get(bag.bagId));
        }

        // Per-client total equals the sum of all per-bag totals (the property).
        const sumOfBagTotals = totals.bags.reduce((a, b) => a + b.total, 0);
        const expectedTotal = [...expectedByBag.values()].reduce((a, b) => a + b, 0);
        expect(totals.perClientTotal).toBe(sumOfBagTotals);
        expect(totals.perClientTotal).toBe(expectedTotal);

        // Overall summary is consistent with the per-bag breakdown.
        const activeBags = specs.filter((s) => s.status === 'ACTIVE').length;
        expect(totals.summary.grandTotal).toBe(expectedTotal);
        expect(totals.summary.totalBags).toBe(specs.length);
        expect(totals.summary.activeBags).toBe(activeBags);
        expect(totals.summary.inactiveBags).toBe(specs.length - activeBags);
      }),
      { numRuns: 200 },
    );
  });
});
