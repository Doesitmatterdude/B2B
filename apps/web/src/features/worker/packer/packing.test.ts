import { describe, expect, it } from 'vitest';
import type { PackerQueueItem, ReconciliationItem } from '@bls/shared';
import {
  buildStage3Lines,
  defaultPackingCounts,
  liveReconciliation,
  orderPackerQueue,
  packingCells,
} from './packing';

/**
 * Unit tests for the Packer pure helpers (task 19.1, 19.2). These back the
 * {@link PackerQueue} Hotel-first ordering (Req 10.1) and the
 * {@link PackingCountFlow} three-way reconciliation display + Stage 3 line
 * assembly (Req 10.2-10.4), mirroring the server's `@bls/shared` math so web and
 * API agree.
 */

function queueItem(
  partial: Partial<PackerQueueItem> & Pick<PackerQueueItem, 'lotId' | 'clientType'>,
): PackerQueueItem {
  return {
    clientId: 'c-1',
    status: 'IRONED',
    blocked: false,
    stage1At: null,
    itemCount: 1,
    ...partial,
  };
}

const items: ReconciliationItem[] = [
  {
    itemTypeId: 'it-1',
    bagId: null,
    stage1: 10,
    stage2: 9,
    stage3: 0,
    netShortfall: 0,
    pickupToTagging: 0,
    taggingToPacking: 0,
  },
  {
    itemTypeId: 'it-2',
    bagId: 'bag-a',
    stage1: 4,
    stage2: 4,
    stage3: 0,
    netShortfall: 0,
    pickupToTagging: 0,
    taggingToPacking: 0,
  },
];

describe('packer queue ordering (Req 10.1)', () => {
  it('orders Hotel-client lots first, then others, each by earliest Stage 1', () => {
    const ordered = orderPackerQueue([
      queueItem({ lotId: 'a', clientType: 'HOSTEL', stage1At: '2026-07-01T08:00:00.000Z' }),
      queueItem({ lotId: 'b', clientType: 'HOTEL', stage1At: '2026-07-01T09:00:00.000Z' }),
      queueItem({ lotId: 'c', clientType: 'HOTEL', stage1At: '2026-07-01T07:00:00.000Z' }),
      queueItem({ lotId: 'd', clientType: 'PG', stage1At: '2026-07-01T06:00:00.000Z' }),
    ]);
    expect(ordered.map((l) => l.lotId)).toEqual(['c', 'b', 'd', 'a']);
  });

  it('places lots with no Stage 1 timestamp last within their group', () => {
    const ordered = orderPackerQueue([
      queueItem({ lotId: 'a', clientType: 'HOTEL', stage1At: null }),
      queueItem({ lotId: 'b', clientType: 'HOTEL', stage1At: '2026-07-01T07:00:00.000Z' }),
    ]);
    expect(ordered.map((l) => l.lotId)).toEqual(['b', 'a']);
  });
});

describe('packing cells + reconciliation (Req 10.2-10.4)', () => {
  it('builds cells defaulting the recount to the Stage 2 reference', () => {
    const cells = packingCells(items);
    expect(cells.map((c) => c.key)).toEqual(['it-1', 'it-2__bag-a']);
    expect(defaultPackingCounts(cells)).toEqual({ 'it-1': 9, 'it-2__bag-a': 4 });
  });

  it('computes live net shortfall + attribution from the Packer entry', () => {
    const cells = packingCells(items);
    const { rows, lotNetShortfall } = liveReconciliation(cells, {
      'it-1': 7,
      'it-2__bag-a': 4,
    });

    // it-1: s1=10, s2=9, s3=7 → net=3, p2t=1, t2p=2.
    expect(rows[0]).toMatchObject({
      netShortfall: 3,
      pickupToTagging: 1,
      taggingToPacking: 2,
    });
    // it-2: s1=4, s2=4, s3=4 → net=0.
    expect(rows[1].netShortfall).toBe(0);
    expect(lotNetShortfall).toBe(3);
  });

  it('assembles one Stage 3 line per cell preserving bag association', () => {
    const cells = packingCells(items);
    expect(buildStage3Lines(cells, { 'it-1': 8, 'it-2__bag-a': 4 })).toEqual([
      { itemTypeId: 'it-1', bagId: null, quantity: 8 },
      { itemTypeId: 'it-2', bagId: 'bag-a', quantity: 4 },
    ]);
  });
});
