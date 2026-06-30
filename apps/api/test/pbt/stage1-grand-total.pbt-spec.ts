import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { countLinesGrandTotal } from '@bls/shared';
import { buildStage1Service, deliveryBoyPrincipal } from './stage1-mem';

// Feature: bucato-laundry-service, Property 6: Grand-total equals sum of item
// (and bag) counts — For any set of per-item count inputs (including per-bag
// inputs when the client has active bags), the computed grand total equals the
// arithmetic sum of all per-item counts across all bags.
// Validates: Requirements 8.2, 8.7

/**
 * A per-item line spec: a quantity (0..9,999, Req 8.8) and a bag selector. The
 * selector picks one of the client's seeded active bags by index, or `-1` for a
 * standard (no-bag) line — so generated submissions mix bag-grouped and
 * standard lines, exactly the Hostel/PG-with-bags shape of Req 8.7.
 */
const lineSpecArb = fc.record({
  quantity: fc.integer({ min: 0, max: 9_999 }),
  bagSelector: fc.integer({ min: -1, max: 3 }),
});

const submissionArb = fc.record({
  bagCount: fc.integer({ min: 0, max: 3 }),
  lines: fc.array(lineSpecArb, { minLength: 1, maxLength: 8 }),
});

describe('Property 6: grand-total equals sum of item (and bag) counts', () => {
  it('server roll-up grand total equals the arithmetic sum across all bags', async () => {
    await fc.assert(
      fc.asyncProperty(submissionArb, async ({ bagCount, lines: specs }) => {
        const { service, db } = buildStage1Service();
        const tenantId = randomUUID();
        // PG client so bags are eligible; seed `bagCount` ACTIVE bags.
        const clientId = db.seedClient(tenantId, 'PG');
        const bagIds = Array.from({ length: bagCount }, () =>
          db.seedBag(tenantId, clientId, 'ACTIVE'),
        );

        // Build the submission lines, mapping each bag selector to a real active
        // bag id (or null for a standard line when no bag is selected/available).
        const lines = specs.map((spec) => {
          const useBag = spec.bagSelector >= 0 && bagIds.length > 0;
          const bagId = useBag
            ? bagIds[spec.bagSelector % bagIds.length]
            : null;
          return { itemTypeId: randomUUID(), bagId, quantity: spec.quantity };
        });

        const result = await service.submit(
          deliveryBoyPrincipal(tenantId, clientId),
          {
            clientId,
            idempotencyKey: randomUUID(),
            recordedAt: new Date().toISOString(),
            gps: { lat: 12.97, lng: 77.59 },
            signatureMediaId: randomUUID(),
            lines,
          },
        );

        const expected = lines.reduce((sum, l) => sum + l.quantity, 0);

        // The shared pure helper, the server roll-up grand total, and the sum of
        // the per-item roll-up rows all agree (the property).
        expect(countLinesGrandTotal(lines)).toBe(expected);
        expect(result.grandTotal).toBe(expected);
        expect(result.items.reduce((s, i) => s + i.stage1Count, 0)).toBe(expected);
      }),
      { numRuns: 200 },
    );
  });
});
