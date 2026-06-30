import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import type { SyncUpdateLotEntry } from '@bls/shared';
import { AppException } from '../../src/common/errors/error-codes';
import { versionDriftArb } from './generators';
import { buildSyncService, deliveryBoyPrincipal } from './sync-mem';

// Feature: bucato-laundry-service, Property 27: Optimistic-concurrency conflict
// detection — For any synchronized entry whose captured base version token does
// not equal the current server version token of the target record, the entry is
// rejected as a conflict and the existing server state is retained; when the
// base version matches, the entry is applied and the server version token is
// incremented.
// Validates: Requirements 16.7, 16.8

const recordedAtArb = fc
  .date({ min: new Date('2020-01-01T00:00:00Z'), max: new Date('2035-01-01T00:00:00Z') })
  .map((d) => d.toISOString());

describe('Property 27: optimistic-concurrency conflict detection', () => {
  it('rejects a base-version mismatch (server state retained) and applies + increments on a match', async () => {
    await fc.assert(
      fc.asyncProperty(
        versionDriftArb,
        recordedAtArb,
        async (drift, recordedAt) => {
          const { service, db } = buildSyncService();
          const tenantId = randomUUID();
          const clientId = db.seedClient(tenantId, 'SCHOOL');
          const principal = deliveryBoyPrincipal(tenantId, clientId);

          // Seed an existing lot at the SERVER version; the offline entry carries
          // the captured BASE version.
          const lotId = db.seedLot(tenantId, clientId, drift.server);

          const entry: SyncUpdateLotEntry = {
            op: 'UPDATE_LOT',
            idempotencyKey: randomUUID(),
            recordedAt,
            lotId,
            baseVersion: drift.base,
            deliveredPending: true,
          };

          if (drift.base === drift.server) {
            // Match: applied, version incremented by exactly one, mutation took.
            const { created, result } = await service.apply(principal, entry);
            expect(created).toBe(false);
            expect(result.outcome).toBe('APPLIED');
            expect(result.version).toBe(drift.server + 1);
            const row = db.lotById(lotId);
            expect(row?.version).toBe(drift.server + 1);
            expect(row?.deliveredPending).toBe(true);
          } else {
            // Mismatch: rejected as a version conflict; server state UNCHANGED.
            await expect(service.apply(principal, entry)).rejects.toMatchObject({
              code: 'SYNC_VERSION_CONFLICT',
            });
            const row = db.lotById(lotId);
            expect(row?.version).toBe(drift.server); // not incremented
            expect(row?.deliveredPending).toBe(false); // mutation not applied
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rejects an entry targeting a record that no longer exists with SYNC_CONFLICT', async () => {
    const { service, db } = buildSyncService();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId, 'SCHOOL');
    const principal = deliveryBoyPrincipal(tenantId, clientId);

    const entry: SyncUpdateLotEntry = {
      op: 'UPDATE_LOT',
      idempotencyKey: randomUUID(),
      recordedAt: new Date().toISOString(),
      lotId: randomUUID(), // never created
      baseVersion: 0,
    };

    await expect(service.apply(principal, entry)).rejects.toBeInstanceOf(
      AppException,
    );
    await expect(service.apply(principal, entry)).rejects.toMatchObject({
      code: 'SYNC_CONFLICT',
    });
  });
});
