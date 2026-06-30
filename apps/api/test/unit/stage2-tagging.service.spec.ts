import { randomUUID } from 'node:crypto';
import { buildStage2Harness, taggerPrincipal } from '../pbt/stage2-mem';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';

/**
 * Unit tests for the Stage 2 tagging service (task 18.1).
 *
 * Verifies the behaviours called out by Requirement 9 / 12.6:
 *  - a clean recount (no difference) advances COLLECTED → TAGGED and persists
 *    Stage 2 CountEntry rows + roll-up (9.5, 12.6)
 *  - an UNCLASSIFIED per-item difference is rejected with VALIDATION_FAILED,
 *    persisting nothing (9.3)
 *  - a classified difference records a discrepancy: lot stays COLLECTED, is
 *    blocked, and an Admin_Alert outbox row is written in the same tx (9.7,
 *    12.3, 25.1)
 *  - a defect without an attached photo is rejected with VALIDATION_FAILED (9.4)
 *  - a replay (same idempotency key) returns current state without duplicating
 *  - a non-Tagger role is denied at the service layer (2.4)
 */
function buildLot(db: ReturnType<typeof buildStage2Harness>['db'], tenantId: string, clientId: string) {
  return db.seedLot({
    tenantId,
    clientId,
    status: 'COLLECTED',
    items: [
      { itemTypeId: randomUUID(), bagId: null, stage1: 10 },
      { itemTypeId: randomUUID(), bagId: null, stage1: 4 },
    ],
    stage1Complete: true,
  });
}

function linesFromDb(db: ReturnType<typeof buildStage2Harness>['db'], lotId: string) {
  return db.lotItems
    .filter((i) => i.lotId === lotId)
    .map((i) => ({ itemTypeId: i.itemTypeId, bagId: null as string | null, quantity: i.stage1Count }));
}

describe('Stage2TaggingService', () => {
  it('advances COLLECTED → TAGGED on a clean recount, persisting Stage 2 entries + roll-up (Req 9.5, 12.6)', async () => {
    const { stage2, db } = buildStage2Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const lotId = buildLot(db, tenantId, clientId);

    const result = await stage2.submit(taggerPrincipal(tenantId, clientId), lotId, {
      baseVersion: 0,
      idempotencyKey: randomUUID(),
      recordedAt: '2026-07-01T08:00:00.000Z',
      lines: linesFromDb(db, lotId),
      discrepancies: [],
      defects: [],
    });

    expect(result.status).toBe('TAGGED');
    expect(result.blocked).toBe(false);
    expect(result.hasDiscrepancy).toBe(false);
    expect(result.grandTotal).toBe(14);
    expect(db.countEntries.filter((e) => e.stage === 'STAGE_2')).toHaveLength(2);
    expect(db.lotItems.every((i) => i.stage2Count !== null)).toBe(true);
    expect(db.history.some((h) => h.toStatus === 'TAGGED')).toBe(true);
  });

  it('rejects an unclassified difference with VALIDATION_FAILED, persisting nothing (Req 9.3)', async () => {
    const { stage2, db } = buildStage2Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const lotId = buildLot(db, tenantId, clientId);
    const items = db.lotItems.filter((i) => i.lotId === lotId);

    await expect(
      stage2.submit(taggerPrincipal(tenantId, clientId), lotId, {
        baseVersion: 0,
        idempotencyKey: randomUUID(),
        recordedAt: '2026-07-01T08:00:00.000Z',
        // First item differs (10 → 7) but is NOT classified.
        lines: [
          { itemTypeId: items[0].itemTypeId, bagId: null, quantity: 7 },
          { itemTypeId: items[1].itemTypeId, bagId: null, quantity: 4 },
        ],
        discrepancies: [],
        defects: [],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    expect(db.countEntries.some((e) => e.stage === 'STAGE_2')).toBe(false);
    expect(db.lotById(lotId)?.status).toBe('COLLECTED');
    expect(db.lotById(lotId)?.blocked).toBe(false);
  });

  it('records a classified discrepancy: lot stays COLLECTED + blocked + outbox alert (Req 9.7, 12.3)', async () => {
    const { stage2, db } = buildStage2Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const lotId = buildLot(db, tenantId, clientId);
    const items = db.lotItems.filter((i) => i.lotId === lotId);

    const result = await stage2.submit(taggerPrincipal(tenantId, clientId), lotId, {
      baseVersion: 0,
      idempotencyKey: randomUUID(),
      recordedAt: '2026-07-01T08:00:00.000Z',
      lines: [
        { itemTypeId: items[0].itemTypeId, bagId: null, quantity: 7 },
        { itemTypeId: items[1].itemTypeId, bagId: null, quantity: 4 },
      ],
      discrepancies: [
        { itemTypeId: items[0].itemTypeId, bagId: null, kind: 'MISSING', quantity: 3 },
      ],
      defects: [],
    });

    expect(result.status).toBe('COLLECTED');
    expect(result.blocked).toBe(true);
    expect(result.hasDiscrepancy).toBe(true);
    expect(db.discrepancies).toHaveLength(1);
    expect(db.outbox.filter((o) => o.type === 'DISCREPANCY_ALERT')).toHaveLength(1);
    expect(db.history.some((h) => h.toStatus === 'TAGGED')).toBe(false);
  });

  it('rejects a defect without an attached photo with VALIDATION_FAILED (Req 9.4)', async () => {
    const { stage2, db } = buildStage2Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const lotId = buildLot(db, tenantId, clientId);
    const items = db.lotItems.filter((i) => i.lotId === lotId);

    await expect(
      stage2.submit(taggerPrincipal(tenantId, clientId), lotId, {
        baseVersion: 0,
        idempotencyKey: randomUUID(),
        recordedAt: '2026-07-01T08:00:00.000Z',
        lines: linesFromDb(db, lotId),
        discrepancies: [],
        // Defect carries a kind but NO photoMediaId.
        defects: [{ itemTypeId: items[0].itemTypeId, bagId: null, kind: 'TORN' } as never],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    expect(db.defects).toHaveLength(0);
    expect(db.lotById(lotId)?.status).toBe('COLLECTED');
  });

  it('dedupes a replay by idempotency key: returns current state without duplicating (Req 16.3)', async () => {
    const { stage2, db } = buildStage2Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const lotId = buildLot(db, tenantId, clientId);
    const principal = taggerPrincipal(tenantId, clientId);
    const submission = {
      baseVersion: 0,
      idempotencyKey: randomUUID(),
      recordedAt: '2026-07-01T08:00:00.000Z',
      lines: linesFromDb(db, lotId),
      discrepancies: [],
      defects: [],
    };

    const first = await stage2.submit(principal, lotId, submission);
    const replay = await stage2.submit(principal, lotId, submission);

    expect(first.deduped).toBe(false);
    expect(replay.deduped).toBe(true);
    expect(db.countEntries.filter((e) => e.stage === 'STAGE_2')).toHaveLength(2);
  });

  it('denies a non-Tagger role at the service layer (Req 2.4)', async () => {
    const { stage2, db } = buildStage2Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const lotId = buildLot(db, tenantId, clientId);
    const packer: AuthPrincipal = {
      userId: randomUUID(),
      tenantId,
      role: 'PACKER',
      clientScope: [clientId],
    };

    await expect(
      stage2.submit(packer, lotId, {
        baseVersion: 0,
        idempotencyKey: randomUUID(),
        recordedAt: '2026-07-01T08:00:00.000Z',
        lines: linesFromDb(db, lotId),
        discrepancies: [],
        defects: [],
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
  });
});
