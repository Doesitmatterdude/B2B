import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import type { DiscrepancyKind } from '@bls/shared';
import { AppException } from '../../src/common/errors/error-codes';
import { buildStage2Harness, taggerPrincipal } from './stage2-mem';

// Feature: bucato-laundry-service, Property 11: Discrepancy block until
// acknowledgement — For any Lot with a recorded but unacknowledged discrepancy,
// any submission for the next stage is rejected with a discrepancy-block error,
// and the next stage becomes permitted only after an Admin acknowledgement.
// Validates: Requirements 12.3, 12.4, 12.5

const KINDS: DiscrepancyKind[] = ['MISSING', 'EXTRA', 'UNKNOWN', 'FOUND'];

/** A lot item plus a (non-zero) delta that makes its recount differ. */
const itemArb = fc.record({
  itemTypeId: fc.constant(null).map(() => randomUUID()),
  stage1: fc.integer({ min: 1, max: 200 }),
  delta: fc.integer({ min: 1, max: 50 }),
  kindIndex: fc.integer({ min: 0, max: KINDS.length - 1 }),
});

const scenarioArb = fc.record({
  items: fc.array(itemArb, { minLength: 1, maxLength: 5 }),
  /** Which item carries the classified discrepancy. */
  discrepantIndex: fc.nat(),
});

describe('Property 11: discrepancy block until acknowledgement', () => {
  it('blocks the next stage while a discrepancy is unacknowledged; permits it only after Admin ack', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ items, discrepantIndex }) => {
        const { stage2, lots, db } = buildStage2Harness();
        const tenantId = randomUUID();
        const clientId = randomUUID();
        const idx = discrepantIndex % items.length;

        const lotId = db.seedLot({
          tenantId,
          clientId,
          status: 'COLLECTED',
          items: items.map((i) => ({
            itemTypeId: i.itemTypeId,
            bagId: null,
            stage1: i.stage1,
          })),
          stage1Complete: true,
        });

        const tagger = taggerPrincipal(tenantId, clientId);

        // Recount equal to expected for every item EXCEPT the discrepant one,
        // which differs and is classified — recording a discrepancy (Req 9.3).
        const discrepant = items[idx];
        const actual = discrepant.stage1 + discrepant.delta;
        const lines = items.map((i, j) => ({
          itemTypeId: i.itemTypeId,
          bagId: null as string | null,
          quantity: j === idx ? actual : i.stage1,
        }));
        const submission = {
          baseVersion: 0,
          idempotencyKey: randomUUID(),
          recordedAt: new Date().toISOString(),
          lines,
          discrepancies: [
            {
              itemTypeId: discrepant.itemTypeId,
              bagId: null,
              kind: KINDS[discrepant.kindIndex],
              quantity: discrepant.delta,
            },
          ],
          defects: [],
        };

        const result = await stage2.submit(tagger, lotId, submission);

        // Req 9.7 / 12.3: discrepancy recorded → lot stays COLLECTED + blocked,
        // the TAGGED transition is withheld, and an Admin_Alert was written to
        // the transactional outbox in the same transaction (Req 25.1).
        expect(result.hasDiscrepancy).toBe(true);
        expect(result.status).toBe('COLLECTED');
        expect(result.blocked).toBe(true);
        expect(db.outbox.some((o) => o.type === 'DISCREPANCY_ALERT')).toBe(true);

        // Req 12.3/12.4: while blocked, advancing the lifecycle (COLLECTED →
        // TAGGED) is rejected with a discrepancy-block error and status retained.
        const blockedVersion = db.lotById(lotId)!.version;
        let blockedErr: unknown;
        try {
          await lots.transition(tagger, lotId, {
            targetStatus: 'TAGGED',
            baseVersion: blockedVersion,
          });
        } catch (err) {
          blockedErr = err;
        }
        expect(blockedErr).toBeInstanceOf(AppException);
        expect((blockedErr as AppException).code).toBe('DISCREPANCY_BLOCK');
        expect(db.lotById(lotId)?.status).toBe('COLLECTED');

        // Req 12.5: an Admin acknowledgement clears the block; the next stage is
        // then permitted and the transition succeeds.
        db.acknowledge(lotId);
        const ackedVersion = db.lotById(lotId)!.version;
        const transitioned = await lots.transition(tagger, lotId, {
          targetStatus: 'TAGGED',
          baseVersion: ackedVersion,
        });
        expect(transitioned.toStatus).toBe('TAGGED');
        expect(db.lotById(lotId)?.status).toBe('TAGGED');
      }),
      { numRuns: 150 },
    );
  });
});
