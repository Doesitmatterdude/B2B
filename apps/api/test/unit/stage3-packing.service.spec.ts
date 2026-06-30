import { randomUUID } from 'node:crypto';
import { buildStage3Harness, packerPrincipal } from '../pbt/stage3-mem';
import type { AuthPrincipal } from '../../src/modules/auth/auth-user.lookup';

/**
 * Unit tests for the Stage 3 packing service (task 19.2).
 *
 * Verifies the behaviours called out by Requirement 10 / 12.6:
 *  - a clean pack (no flags) advances IRONED → PACKED and persists Stage 3
 *    CountEntry rows + roll-up (10.9, 12.6)
 *  - a lot net shortfall over the threshold auto-creates exactly one
 *    Investigation + a shortfall Admin_Alert (10.6)
 *  - a shortfall at/under the threshold creates no Investigation (10.6)
 *  - a Missing flag without a note or photo is rejected (10.7, 10.8)
 *  - a replay (same idempotency key) returns current state without duplicating
 *  - a non-Packer role is denied at the service layer (2.5)
 */
function seed(
  db: ReturnType<typeof buildStage3Harness>['db'],
  tenantId: string,
  clientId: string,
  items: { stage1: number; stage2: number }[],
  threshold = 5,
) {
  db.seedThreshold(tenantId, threshold);
  const itemTypeIds = items.map(() => randomUUID());
  const lotId = db.seedIronedLot({
    tenantId,
    clientId,
    items: items.map((it, i) => ({
      itemTypeId: itemTypeIds[i],
      bagId: null,
      stage1: it.stage1,
      stage2: it.stage2,
    })),
  });
  return { lotId, itemTypeIds };
}

describe('Stage3PackingService', () => {
  it('advances IRONED → PACKED on a clean pack, persisting Stage 3 entries + roll-up (Req 10.9, 12.6)', async () => {
    const { stage3, db } = buildStage3Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const { lotId, itemTypeIds } = seed(db, tenantId, clientId, [
      { stage1: 10, stage2: 10 },
      { stage1: 4, stage2: 4 },
    ]);

    const result = await stage3.submit(packerPrincipal(tenantId, clientId), lotId, {
      baseVersion: 0,
      idempotencyKey: randomUUID(),
      recordedAt: '2026-07-01T08:00:00.000Z',
      lines: [
        { itemTypeId: itemTypeIds[0], bagId: null, quantity: 10 },
        { itemTypeId: itemTypeIds[1], bagId: null, quantity: 4 },
      ],
      discrepancies: [],
      defects: [],
    });

    expect(result.status).toBe('PACKED');
    expect(result.blocked).toBe(false);
    expect(result.grandTotal).toBe(14);
    expect(result.netShortfall).toBe(0);
    expect(result.investigationCreated).toBe(false);
    expect(db.countEntries.filter((e) => e.stage === 'STAGE_3')).toHaveLength(2);
    expect(db.history.some((h) => h.toStatus === 'PACKED')).toBe(true);
  });

  it('auto-creates exactly one Investigation + shortfall alert when net shortfall exceeds the threshold (Req 10.6)', async () => {
    const { stage3, db } = buildStage3Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    // threshold 5; pack 0 of a 10-count item → net shortfall 10 > 5.
    const { lotId, itemTypeIds } = seed(
      db,
      tenantId,
      clientId,
      [{ stage1: 10, stage2: 10 }],
      5,
    );

    const result = await stage3.submit(packerPrincipal(tenantId, clientId), lotId, {
      baseVersion: 0,
      idempotencyKey: randomUUID(),
      recordedAt: '2026-07-01T08:00:00.000Z',
      lines: [{ itemTypeId: itemTypeIds[0], bagId: null, quantity: 0 }],
      discrepancies: [],
      defects: [],
    });

    expect(result.netShortfall).toBe(10);
    expect(result.investigationCreated).toBe(true);
    expect(db.investigationsForLot(lotId)).toHaveLength(1);
    expect(db.outbox.filter((o) => o.type === 'SHORTFALL_ALERT')).toHaveLength(1);
  });

  it('creates no Investigation when the shortfall does not exceed the threshold (Req 10.6)', async () => {
    const { stage3, db } = buildStage3Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    // threshold 5; net shortfall exactly 5 → does NOT exceed.
    const { lotId, itemTypeIds } = seed(
      db,
      tenantId,
      clientId,
      [{ stage1: 10, stage2: 10 }],
      5,
    );

    const result = await stage3.submit(packerPrincipal(tenantId, clientId), lotId, {
      baseVersion: 0,
      idempotencyKey: randomUUID(),
      recordedAt: '2026-07-01T08:00:00.000Z',
      lines: [{ itemTypeId: itemTypeIds[0], bagId: null, quantity: 5 }],
      discrepancies: [],
      defects: [],
    });

    expect(result.netShortfall).toBe(5);
    expect(result.investigationCreated).toBe(false);
    expect(db.investigationsForLot(lotId)).toHaveLength(0);
  });

  it('rejects a Missing flag without a note or photo with VALIDATION_FAILED (Req 10.7, 10.8)', async () => {
    const { stage3, db } = buildStage3Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const { lotId, itemTypeIds } = seed(db, tenantId, clientId, [
      { stage1: 10, stage2: 10 },
    ]);

    await expect(
      stage3.submit(packerPrincipal(tenantId, clientId), lotId, {
        baseVersion: 0,
        idempotencyKey: randomUUID(),
        recordedAt: '2026-07-01T08:00:00.000Z',
        lines: [{ itemTypeId: itemTypeIds[0], bagId: null, quantity: 7 }],
        // Missing flag with neither note nor photo.
        discrepancies: [
          { itemTypeId: itemTypeIds[0], bagId: null, kind: 'MISSING', quantity: 3 },
        ],
        defects: [],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    expect(db.countEntries.some((e) => e.stage === 'STAGE_3')).toBe(false);
    expect(db.lotById(lotId)?.status).toBe('IRONED');
  });

  it('records a complete Missing flag: lot blocked + discrepancy alert, PACKED withheld (Req 10.7, 12.3)', async () => {
    const { stage3, db } = buildStage3Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const { lotId, itemTypeIds } = seed(db, tenantId, clientId, [
      { stage1: 10, stage2: 10 },
    ]);

    const result = await stage3.submit(packerPrincipal(tenantId, clientId), lotId, {
      baseVersion: 0,
      idempotencyKey: randomUUID(),
      recordedAt: '2026-07-01T08:00:00.000Z',
      lines: [{ itemTypeId: itemTypeIds[0], bagId: null, quantity: 7 }],
      discrepancies: [
        {
          itemTypeId: itemTypeIds[0],
          bagId: null,
          kind: 'MISSING',
          quantity: 3,
          note: 'three pillowcases not in the lot',
          photoMediaId: randomUUID(),
        },
      ],
      defects: [],
    });

    expect(result.hasDiscrepancy).toBe(true);
    expect(result.blocked).toBe(true);
    expect(result.status).toBe('IRONED');
    expect(db.outbox.filter((o) => o.type === 'DISCREPANCY_ALERT')).toHaveLength(1);
    expect(db.history.some((h) => h.toStatus === 'PACKED')).toBe(false);
  });

  it('dedupes a replay by idempotency key without duplicating Stage 3 entries (Req 16.3)', async () => {
    const { stage3, db } = buildStage3Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const { lotId, itemTypeIds } = seed(db, tenantId, clientId, [
      { stage1: 10, stage2: 10 },
    ]);
    const principal = packerPrincipal(tenantId, clientId);
    const submission = {
      baseVersion: 0,
      idempotencyKey: randomUUID(),
      recordedAt: '2026-07-01T08:00:00.000Z',
      lines: [{ itemTypeId: itemTypeIds[0], bagId: null, quantity: 10 }],
      discrepancies: [],
      defects: [],
    };

    const first = await stage3.submit(principal, lotId, submission);
    const replay = await stage3.submit(principal, lotId, submission);

    expect(first.deduped).toBe(false);
    expect(replay.deduped).toBe(true);
    expect(db.countEntries.filter((e) => e.stage === 'STAGE_3')).toHaveLength(1);
  });

  it('denies a non-Packer role at the service layer (Req 2.5)', async () => {
    const { stage3, db } = buildStage3Harness();
    const tenantId = randomUUID();
    const clientId = randomUUID();
    const { lotId, itemTypeIds } = seed(db, tenantId, clientId, [
      { stage1: 10, stage2: 10 },
    ]);
    const tagger: AuthPrincipal = {
      userId: randomUUID(),
      tenantId,
      role: 'TAGGER',
      clientScope: [clientId],
    };

    await expect(
      stage3.submit(tagger, lotId, {
        baseVersion: 0,
        idempotencyKey: randomUUID(),
        recordedAt: '2026-07-01T08:00:00.000Z',
        lines: [{ itemTypeId: itemTypeIds[0], bagId: null, quantity: 10 }],
        discrepancies: [],
        defects: [],
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN_ROLE' });
  });
});
