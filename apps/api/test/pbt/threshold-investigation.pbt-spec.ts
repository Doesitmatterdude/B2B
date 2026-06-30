import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { buildStage3Harness, packerPrincipal } from './stage3-mem';

// Feature: bucato-laundry-service, Property 9: Threshold-triggered single
// investigation — For any Lot, exactly one Investigation is created when the lot
// net shortfall exceeds the configured Shortfall_Threshold, and none is created
// otherwise.
// Validates: Requirements 10.6

/**
 * A per-item triple where Stage 3 never exceeds Stage 1 (a non-negative
 * shortfall) and Stage 2 sits between them — the realistic packing shape. The
 * generated lot net shortfall straddles the configured threshold so both
 * branches (investigation created / not created) are exercised.
 */
const itemArb = fc
  .record({
    itemTypeId: fc.constant(null).map(() => randomUUID()),
    stage1: fc.integer({ min: 0, max: 40 }),
    drop: fc.integer({ min: 0, max: 40 }),
    midDrop: fc.integer({ min: 0, max: 40 }),
  })
  .map(({ itemTypeId, stage1, drop, midDrop }) => {
    const stage3 = Math.max(stage1 - drop, 0);
    // Stage 2 between Stage 3 and Stage 1 (inclusive).
    const stage2 = Math.min(stage1, Math.max(stage3, stage1 - midDrop));
    return { itemTypeId, stage1, stage2, stage3 };
  });

const scenarioArb = fc.record({
  items: fc.array(itemArb, { minLength: 1, maxLength: 6 }),
  threshold: fc.integer({ min: 0, max: 30 }),
});

describe('Property 9: threshold-triggered single investigation', () => {
  it('creates exactly one Investigation iff the lot net shortfall exceeds the configured threshold; idempotent on re-submission', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ items, threshold }) => {
        const { stage3, db } = buildStage3Harness();
        const tenantId = randomUUID();
        const clientId = randomUUID();
        db.seedThreshold(tenantId, threshold);

        const lotId = db.seedIronedLot({
          tenantId,
          clientId,
          items: items.map((i) => ({
            itemTypeId: i.itemTypeId,
            bagId: null,
            stage1: i.stage1,
            stage2: i.stage2,
          })),
        });
        const packer = packerPrincipal(tenantId, clientId);

        const lotNetShortfall = items.reduce(
          (sum, i) => sum + Math.max(i.stage1 - i.stage3, 0),
          0,
        );
        const shouldInvestigate = lotNetShortfall > threshold;

        const result = await stage3.submit(packer, lotId, {
          baseVersion: 0,
          idempotencyKey: randomUUID(),
          recordedAt: new Date().toISOString(),
          lines: items.map((i) => ({
            itemTypeId: i.itemTypeId,
            bagId: null as string | null,
            quantity: i.stage3,
          })),
          discrepancies: [],
          defects: [],
        });

        // The computed net shortfall + the auto-investigation decision agree with
        // the threshold rule (Req 10.6).
        expect(result.netShortfall).toBe(lotNetShortfall);
        expect(result.investigationCreated).toBe(shouldInvestigate);

        // Exactly one Investigation iff the shortfall exceeds the threshold.
        expect(db.investigationsForLot(lotId)).toHaveLength(
          shouldInvestigate ? 1 : 0,
        );
        // A shortfall alert is raised exactly when an Investigation is created.
        expect(db.outbox.filter((o) => o.type === 'SHORTFALL_ALERT')).toHaveLength(
          shouldInvestigate ? 1 : 0,
        );

        // No discrepancy was flagged → the lot advanced IRONED → PACKED (Req 10.9).
        expect(result.status).toBe('PACKED');

        // Idempotent per lot (Req 10.6): a Stage 3 re-submission that still
        // exceeds the threshold does NOT create a second Investigation.
        const afterFirst = db.lotById(lotId)!.version;
        await stage3.submit(packer, lotId, {
          baseVersion: afterFirst,
          idempotencyKey: randomUUID(),
          recordedAt: new Date().toISOString(),
          lines: items.map((i) => ({
            itemTypeId: i.itemTypeId,
            bagId: null as string | null,
            quantity: i.stage3,
          })),
          discrepancies: [],
          defects: [],
        });
        expect(db.investigationsForLot(lotId)).toHaveLength(
          shouldInvestigate ? 1 : 0,
        );
      }),
      { numRuns: 150 },
    );
  });
});
