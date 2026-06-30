import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import {
  perItemNetShortfall,
  pickupToTaggingAttribution,
  reconcileLot,
  taggingToPackingAttribution,
} from '@bls/shared';

// Feature: bucato-laundry-service, Property 8: Net shortfall and stage-interval
// attribution — For any per-item Stage 1, Stage 2, and Stage 3 counts, the
// per-item net shortfall equals max(stage1 - stage3, 0) and the lot net
// shortfall equals their sum; the Pickup-to-Tagging attribution equals
// max(stage1 - stage2, 0) and the Tagging-to-Packing attribution equals
// max(stage2 - stage3, 0).
// Validates: Requirements 10.3, 10.4

/**
 * A per-item triple of Stage 1/2/3 counts. The three stages are INDEPENDENT
 * non-negative integers (counts can rise or fall between stages — e.g. a Found
 * item raises Stage 2 above Stage 1), so the clamp-at-zero behaviour of the
 * shortfall/attribution definitions is exercised in both directions.
 */
const itemArb = fc.record({
  itemTypeId: fc.constant(null).map(() => randomUUID()),
  bagId: fc.option(fc.constant(null).map(() => randomUUID()), { nil: null }),
  stage1: fc.integer({ min: 0, max: 9_999 }),
  stage2: fc.integer({ min: 0, max: 9_999 }),
  stage3: fc.integer({ min: 0, max: 9_999 }),
});

describe('Property 8: net shortfall and stage-interval attribution', () => {
  it('per-item net shortfall and both interval attributions match the clamped-difference definition; lot total is their sum', () => {
    fc.assert(
      fc.property(
        fc.array(itemArb, { minLength: 1, maxLength: 12 }),
        (items) => {
          const result = reconcileLot(items);

          let expectedLotNet = 0;
          let expectedPickupToTagging = 0;
          let expectedTaggingToPacking = 0;
          const expectedPerBag = new Map<string, number>();

          result.items.forEach((row, i) => {
            const src = items[i];

            // Per-item net shortfall = max(s1 - s3, 0) (Req 10.3).
            const net = Math.max(src.stage1 - src.stage3, 0);
            expect(row.netShortfall).toBe(net);
            expect(perItemNetShortfall(src.stage1, src.stage3)).toBe(net);

            // Pickup-to-Tagging = max(s1 - s2, 0); Tagging-to-Packing = max(s2 - s3, 0) (Req 10.4).
            const p2t = Math.max(src.stage1 - src.stage2, 0);
            const t2p = Math.max(src.stage2 - src.stage3, 0);
            expect(row.pickupToTagging).toBe(p2t);
            expect(row.taggingToPacking).toBe(t2p);
            expect(pickupToTaggingAttribution(src.stage1, src.stage2)).toBe(p2t);
            expect(taggingToPackingAttribution(src.stage2, src.stage3)).toBe(t2p);

            expectedLotNet += net;
            expectedPickupToTagging += p2t;
            expectedTaggingToPacking += t2p;
            if (src.bagId) {
              expectedPerBag.set(
                src.bagId,
                (expectedPerBag.get(src.bagId) ?? 0) + net,
              );
            }
          });

          // Lot net shortfall is the sum of per-item net shortfalls (Req 10.3).
          expect(result.lotNetShortfall).toBe(expectedLotNet);
          expect(result.pickupToTaggingTotal).toBe(expectedPickupToTagging);
          expect(result.taggingToPackingTotal).toBe(expectedTaggingToPacking);

          // Per-bag roll-up equals the sum of its items' net shortfalls (Req 10.5).
          for (const bag of result.perBag) {
            expect(bag.netShortfall).toBe(expectedPerBag.get(bag.bagId));
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
