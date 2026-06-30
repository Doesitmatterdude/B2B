import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { countCellKey } from '@bls/shared';
import { buildStage4Harness, deliveryBoyPrincipal } from './stage4-mem';

// Feature: bucato-laundry-service, Property 14: Delivery-pending lifecycle —
// For any Stage 4 count where one or more per-item counts are below their
// Stage 3 reference, every shortfall item must be classified as Missing or
// Deferred, the Lot enters the DELIVERED-with-pending state, and the Lot
// transitions to COMPLETED only once all Missing and Deferred items are resolved.
// Validates: Requirements 11.4, 11.6, 11.7, 13.5

/** A single item with its Stage 3 reference and a Stage 4 count that may be at, below, or above it. */
const itemArb = fc.record({
  itemTypeId: fc.constant(null).map(() => randomUUID()),
  stage3: fc.integer({ min: 1, max: 50 }),
  /** The delta from stage3: 0 means exact match, <0 means shortfall, >0 means surplus. */
  delta: fc.integer({ min: -10, max: 5 }),
});

/** A scenario with 1-5 items and a classification kind per shortfall cell. */
const scenarioArb = fc.record({
  items: fc.array(itemArb, { minLength: 1, maxLength: 5 }),
  classifyAs: fc.constantFrom('MISSING' as const, 'DEFERRED' as const),
});

describe('Property 14: delivery-pending lifecycle', () => {
  it('enters DELIVERED-with-pending on shortfall, classifies every shortfall, and COMPLETED only after all resolved', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ items, classifyAs }) => {
        const { stage4, db } = buildStage4Harness();
        const tenantId = randomUUID();
        const clientId = randomUUID();

        const lotId = db.seedReadyLot({
          tenantId,
          clientId,
          items: items.map((i) => ({
            itemTypeId: i.itemTypeId,
            bagId: null,
            stage1: i.stage3, // Keep them consistent for simplicity.
            stage2: i.stage3,
            stage3: i.stage3,
          })),
        });

        const principal = deliveryBoyPrincipal(tenantId, clientId);

        // Build the Stage 4 lines; each item counts as stage3 + delta (clamped to 0).
        const lines = items.map((item) => ({
          itemTypeId: item.itemTypeId,
          bagId: null as string | null,
          quantity: Math.max(0, item.stage3 + item.delta),
        }));

        // Determine which cells have shortfalls.
        const shortfalls = items
          .map((item, i) => ({
            ...item,
            quantity: lines[i].quantity,
            shortfall: Math.max(item.stage3 - lines[i].quantity, 0),
          }))
          .filter((s) => s.shortfall > 0);

        const hasShortfall = shortfalls.length > 0;

        // Build pendingItems for each shortfall.
        const pendingItems = shortfalls.map((s) => ({
          itemTypeId: s.itemTypeId,
          bagId: null as string | null,
          kind: classifyAs,
          quantity: s.shortfall,
        }));

        const submission = {
          baseVersion: 0,
          idempotencyKey: randomUUID(),
          recordedAt: new Date().toISOString(),
          gps: { lat: 12.9716, lng: 77.5946 },
          signatureMediaId: randomUUID(),
          lines,
          pendingItems,
        };

        const result = await stage4.submit(principal, lotId, submission);

        if (!hasShortfall) {
          // Req 11.5: all match → DELIVERED, no pending.
          expect(result.status).toBe('DELIVERED');
          expect(result.deliveredPending).toBe(false);
          expect(result.pendingItems).toHaveLength(0);
          return;
        }

        // Req 11.6: shortfalls → DELIVERED-with-pending.
        expect(result.status).toBe('DELIVERED');
        expect(result.deliveredPending).toBe(true);
        expect(result.pendingItems.length).toBe(shortfalls.length);

        // Each pending item is classified with the correct kind (Req 11.4).
        for (const pending of result.pendingItems) {
          expect(pending.kind).toBe(classifyAs);
          expect(pending.resolved).toBe(false);
        }

        // Req 13.5: COMPLETED is blocked while unresolved pending items remain.
        const lot = db.lotById(lotId)!;
        expect(lot.status).toBe('DELIVERED');
        expect(lot.deliveredPending).toBe(true);

        // Resolve each pending item one at a time.
        const pendingRows = db.pendingForLot(lotId);
        for (let i = 0; i < pendingRows.length; i++) {
          const resolveResult = await stage4.resolvePending(
            principal,
            lotId,
            pendingRows[i].id,
          );

          if (i < pendingRows.length - 1) {
            // Still unresolved items remain: NOT COMPLETED.
            expect(resolveResult.completed).toBe(false);
            expect(resolveResult.status).toBe('DELIVERED');
            expect(resolveResult.deliveredPending).toBe(true);
          } else {
            // Req 11.7: last item resolved → transition to COMPLETED.
            expect(resolveResult.completed).toBe(true);
            expect(resolveResult.status).toBe('COMPLETED');
            expect(resolveResult.deliveredPending).toBe(false);
          }
        }

        // Final verification: lot is COMPLETED.
        const finalLot = db.lotById(lotId)!;
        expect(finalLot.status).toBe('COMPLETED');
        expect(finalLot.deliveredPending).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});
