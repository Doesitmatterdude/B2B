import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import type { SyncCreateLotEntry } from '@bls/shared';
import { buildSyncService, deliveryBoyPrincipal } from './sync-mem';

// Feature: bucato-laundry-service, Property 2: Offline-sync idempotence —
// For any Stage 1 or Stage 4 entry carrying an idempotency key, applying that
// entry one time or any number of times (in any interleaving or repetition)
// produces exactly one Lot/count record for that key and an identical final
// server state as applying it once.
// Validates: Requirements 8.9, 16.3, 16.4

/** A valid offline Stage 1 pickup line (no bag): integer 0..9,999 (Req 8.8). */
const lineArb = fc.record({
  itemTypeId: fc.uuid(),
  bagId: fc.constant(null),
  quantity: fc.integer({ min: 0, max: 9_999 }),
});

/** A recorded UTC timestamp as an ISO-8601 string. */
const recordedAtArb = fc
  .date({ min: new Date('2020-01-01T00:00:00Z'), max: new Date('2035-01-01T00:00:00Z') })
  .map((d) => d.toISOString());

const scenarioArb = fc.record({
  lines: fc.array(lineArb, { minLength: 1, maxLength: 6 }),
  recordedAt: recordedAtArb,
  // How many times the SAME entry is (re)applied — 1..6 repetitions.
  applications: fc.integer({ min: 1, max: 6 }),
});

describe('Property 2: offline-sync idempotence', () => {
  it('applying the same CREATE_LOT entry any number of times yields exactly one lot and identical state', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (scenario) => {
        const { service, db } = buildSyncService();
        const tenantId = randomUUID();
        const clientId = db.seedClient(tenantId, 'SCHOOL');
        const principal = deliveryBoyPrincipal(tenantId, clientId);

        const idempotencyKey = randomUUID();
        const entry: SyncCreateLotEntry = {
          op: 'CREATE_LOT',
          idempotencyKey,
          recordedAt: scenario.recordedAt,
          submission: {
            clientId,
            idempotencyKey,
            recordedAt: scenario.recordedAt,
            gps: { lat: 12.97, lng: 77.59 },
            signatureMediaId: randomUUID(),
            photoMediaId: null,
            lines: scenario.lines,
          },
        };

        const outcomes = [];
        for (let i = 0; i < scenario.applications; i += 1) {
          outcomes.push(await service.apply(principal, entry));
        }

        // Exactly ONE lot exists for the idempotency key, regardless of replays.
        expect(db.countLotsForKey(tenantId, idempotencyKey)).toBe(1);

        // The first application created it; every subsequent one replayed.
        expect(outcomes[0].created).toBe(true);
        expect(outcomes[0].result.outcome).toBe('APPLIED');
        for (let i = 1; i < outcomes.length; i += 1) {
          expect(outcomes[i].created).toBe(false);
          expect(outcomes[i].result.outcome).toBe('REPLAYED');
        }

        // Final server state is identical to applying once: same lot id, same
        // (unbumped) version, same status — no duplicate count entries.
        const lotIds = new Set(outcomes.map((o) => o.result.lotId));
        expect(lotIds.size).toBe(1);
        const versions = new Set(outcomes.map((o) => o.result.version));
        expect(versions).toEqual(new Set([0]));
        for (const o of outcomes) expect(o.result.status).toBe('COLLECTED');

        // One CountEntry per submitted line (and no duplicates across replays).
        expect(db.countEntries.length).toBe(scenario.lines.length);
        expect(db.lotItems.length).toBe(scenario.lines.length);
      }),
      { numRuns: 100 },
    );
  });
});
