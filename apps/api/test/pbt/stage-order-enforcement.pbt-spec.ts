import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { AppException } from '../../src/common/errors/error-codes';
import { buildStage2Harness, taggerPrincipal } from './stage2-mem';

// Feature: bucato-laundry-service, Property 10: Stage-order enforcement — For
// any count submission for a stage whose immediately preceding stage is not
// complete, the submission is rejected, no count values are persisted for the
// attempted stage, and the error identifies the required preceding stage.
// Validates: Requirements 12.1, 12.2

/** A lot item with its Stage 1 expected count. */
const itemArb = fc.record({
  itemTypeId: fc.constant(null).map(() => randomUUID()),
  stage1: fc.integer({ min: 0, max: 200 }),
});

const scenarioArb = fc.record({
  items: fc.array(itemArb, { minLength: 1, maxLength: 6 }),
  /** Whether Stage 1 (the predecessor of Stage 2) is complete for this lot. */
  stage1Complete: fc.boolean(),
});

describe('Property 10: stage-order enforcement', () => {
  it('accepts Stage 2 iff Stage 1 is complete; else rejects naming Stage 1 and persists nothing', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ items, stage1Complete }) => {
        const { stage2, db } = buildStage2Harness();
        const tenantId = randomUUID();
        const clientId = randomUUID();
        const lotId = db.seedLot({
          tenantId,
          clientId,
          status: 'COLLECTED',
          items: items.map((i) => ({
            itemTypeId: i.itemTypeId,
            bagId: null,
            stage1: i.stage1,
          })),
          stage1Complete,
        });

        // Recount exactly equal to the Stage 1 expected values → no differences,
        // so accept/reject hinges solely on Stage 1 completeness.
        const submission = {
          baseVersion: 0,
          idempotencyKey: randomUUID(),
          recordedAt: new Date().toISOString(),
          lines: items.map((i) => ({
            itemTypeId: i.itemTypeId,
            bagId: null,
            quantity: i.stage1,
          })),
          discrepancies: [],
          defects: [],
        };
        const principal = taggerPrincipal(tenantId, clientId);

        if (stage1Complete) {
          const result = await stage2.submit(principal, lotId, submission);
          expect(result.status).toBe('TAGGED');
          expect(result.hasDiscrepancy).toBe(false);
          // Stage 2 counts were persisted as the source-of-truth entries.
          expect(
            db.countEntries.some((e) => e.stage === 'STAGE_2'),
          ).toBe(true);
          return;
        }

        // Stage 1 incomplete: Stage 2 is rejected with a workflow violation that
        // NAMES Stage 1, and NOTHING is persisted for the attempted stage.
        let thrown: unknown;
        try {
          await stage2.submit(principal, lotId, submission);
        } catch (err) {
          thrown = err;
        }
        expect(thrown).toBeInstanceOf(AppException);
        const appErr = thrown as AppException;
        expect(appErr.code).toBe('WORKFLOW_VIOLATION');
        const named = `${appErr.message} ${JSON.stringify(appErr.errors ?? {})}`;
        expect(named).toMatch(/Stage 1/i);

        // No Stage 2 persistence and the lot did not advance.
        expect(db.countEntries.some((e) => e.stage === 'STAGE_2')).toBe(false);
        expect(db.lotItems.every((i) => i.stage2Count === null)).toBe(true);
        expect(db.lotById(lotId)?.status).toBe('COLLECTED');
        expect(db.history).toHaveLength(0);
      }),
      { numRuns: 200 },
    );
  });
});
