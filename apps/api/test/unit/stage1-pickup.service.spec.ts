import { randomUUID } from 'node:crypto';
import {
  buildStage1Service,
  deliveryBoyPrincipal,
} from '../pbt/stage1-mem';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';

/**
 * Unit tests for the Stage 1 pickup service (task 14.1).
 *
 * Verifies the behaviours called out by Requirement 8 / 12.6:
 *  - creates a Lot in COLLECTED with stage1At, persisting per-item CountEntry
 *    rows rolled up onto LotItem.stage1Count (8.5, 12.6)
 *  - rejects a submission without a client signature with SIGNATURE_REQUIRED,
 *    retaining nothing persisted (8.4)
 *  - dedupes by (tenantId, idempotencyKey): a replay returns the existing lot (8.9)
 *  - rejects counts recorded against an INACTIVE bag with BAG_INACTIVE (7.7)
 *  - enforces the worker role at the service layer (2.3)
 *
 * Only the persistence boundary is replaced by a deterministic in-memory store;
 * the real service, tenancy, and RBAC logic run unmodified.
 */
function validSubmission(clientId: string, overrides: Record<string, unknown> = {}) {
  return {
    clientId,
    idempotencyKey: randomUUID(),
    recordedAt: '2026-06-30T08:00:00.000Z',
    gps: { lat: 12.97, lng: 77.59 },
    signatureMediaId: randomUUID(),
    lines: [
      { itemTypeId: randomUUID(), bagId: null, quantity: 10 },
      { itemTypeId: randomUUID(), bagId: null, quantity: 5 },
    ],
    ...overrides,
  };
}

describe('Stage1PickupService', () => {
  it('creates a COLLECTED lot with stage1At, CountEntry source-of-truth, and roll-up (Req 8.5, 12.6)', async () => {
    const { service, db } = buildStage1Service();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId, 'SCHOOL');

    const result = await service.submit(
      deliveryBoyPrincipal(tenantId, clientId),
      validSubmission(clientId),
    );

    expect(result.status).toBe('COLLECTED');
    expect(result.deduped).toBe(false);
    expect(result.stage1At).toBe('2026-06-30T08:00:00.000Z');
    expect(result.grandTotal).toBe(15);
    expect(result.items).toHaveLength(2);

    // One lot, two lot items, two CountEntry rows (the normalized source of truth).
    expect(db.lots).toHaveLength(1);
    expect(db.lotItems).toHaveLength(2);
    expect(db.countEntries).toHaveLength(2);
    expect(db.countEntries.every((e) => e.stage === 'STAGE_1')).toBe(true);
    // Roll-up reflects the recorded quantities and the version token is bumped.
    expect(db.lotItems.map((i) => i.stage1Count).sort((a, b) => a - b)).toEqual([5, 10]);
    expect(db.lotItems.every((i) => i.version === 1)).toBe(true);
    // The client signature was captured with GPS (Req 8.3, 8.4).
    expect(db.signatures).toHaveLength(1);
    expect(db.signatures[0]).toMatchObject({ stage: 'STAGE_1', gpsLat: 12.97 });
  });

  it('rejects a submission without a client signature with SIGNATURE_REQUIRED, persisting nothing (Req 8.4)', async () => {
    const { service, db } = buildStage1Service();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId, 'SCHOOL');

    await expect(
      service.submit(
        deliveryBoyPrincipal(tenantId, clientId),
        validSubmission(clientId, { signatureMediaId: null }),
      ),
    ).rejects.toMatchObject({ code: 'SIGNATURE_REQUIRED' });

    expect(db.lots).toHaveLength(0);
    expect(db.countEntries).toHaveLength(0);
  });

  it('dedupes by (tenantId, idempotencyKey): a replay returns the existing lot (Req 8.9)', async () => {
    const { service, db } = buildStage1Service();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId, 'SCHOOL');
    const principal = deliveryBoyPrincipal(tenantId, clientId);
    const submission = validSubmission(clientId);

    const first = await service.submit(principal, submission);
    const replay = await service.submit(principal, submission);

    expect(first.deduped).toBe(false);
    expect(replay.deduped).toBe(true);
    expect(replay.lotId).toBe(first.lotId);
    // Still exactly one lot and two count entries — no duplicate created.
    expect(db.lots).toHaveLength(1);
    expect(db.countEntries).toHaveLength(2);
  });

  it('rejects counts recorded against an INACTIVE bag with BAG_INACTIVE (Req 7.7)', async () => {
    const { service, db } = buildStage1Service();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId, 'PG');
    const inactiveBag = db.seedBag(tenantId, clientId, 'INACTIVE');

    await expect(
      service.submit(
        deliveryBoyPrincipal(tenantId, clientId),
        validSubmission(clientId, {
          lines: [{ itemTypeId: randomUUID(), bagId: inactiveBag, quantity: 3 }],
        }),
      ),
    ).rejects.toMatchObject({ code: 'BAG_INACTIVE' });

    expect(db.lots).toHaveLength(0);
  });

  it('denies a non-worker role at the service layer (Req 2.3)', async () => {
    const { service, db } = buildStage1Service();
    const tenantId = randomUUID();
    const clientId = db.seedClient(tenantId, 'SCHOOL');
    const admin: AuthPrincipal = {
      userId: randomUUID(),
      tenantId,
      role: 'ADMIN',
      clientScope: [],
    };

    await expect(
      service.submit(admin, validSubmission(clientId)),
    ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
  });
});
