import { describe, expect, it } from 'vitest';
import {
  deriveLocalStatus,
  mergePickupHistory,
  pickupStatusBadge,
  type LocalPickup,
  type ServerPickup,
} from './history';

const serverPickup = (over: Partial<ServerPickup> = {}): ServerPickup => ({
  lotId: 'lot-1',
  idempotencyKey: null,
  clientId: 'client-1',
  clientName: 'Hotel Sunshine',
  recordedAt: '2026-06-30T08:00:00.000Z',
  grandTotal: 12,
  ...over,
});

const localPickup = (over: Partial<LocalPickup> = {}): LocalPickup => ({
  idempotencyKey: 'key-1',
  clientId: 'client-1',
  recordedAt: '2026-06-30T09:00:00.000Z',
  grandTotal: 5,
  state: 'PENDING',
  ...over,
});

describe('deriveLocalStatus', () => {
  it('maps each queue lifecycle state to a history status (Req 16.6)', () => {
    expect(deriveLocalStatus('PENDING')).toBe('pending');
    expect(deriveLocalStatus('APPLIED')).toBe('synced');
    expect(deriveLocalStatus('CONFLICT')).toBe('conflict');
    expect(deriveLocalStatus('FAILED')).toBe('failed');
  });
});

describe('pickupStatusBadge', () => {
  it('labels conflict and failed with the destructive variant', () => {
    expect(pickupStatusBadge('conflict').variant).toBe('destructive');
    expect(pickupStatusBadge('failed').variant).toBe('destructive');
  });

  it('labels pending as outline and synced as secondary', () => {
    expect(pickupStatusBadge('pending')).toEqual({
      label: 'Pending',
      variant: 'outline',
    });
    expect(pickupStatusBadge('synced')).toEqual({
      label: 'Synced',
      variant: 'secondary',
    });
  });
});

describe('mergePickupHistory', () => {
  it('marks server entries as synced and keeps their details (Req 8.5)', () => {
    const merged = mergePickupHistory([serverPickup()], []);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      source: 'SERVER',
      status: 'synced',
      clientName: 'Hotel Sunshine',
      grandTotal: 12,
    });
  });

  it('surfaces local entries with their derived sync status (Req 16.6)', () => {
    const merged = mergePickupHistory(
      [],
      [
        localPickup({ idempotencyKey: 'p', state: 'PENDING' }),
        localPickup({ idempotencyKey: 'c', state: 'CONFLICT', lastError: 'SYNC_CONFLICT' }),
        localPickup({ idempotencyKey: 'f', state: 'FAILED', lastError: 'boom' }),
      ],
    );
    const byKey = Object.fromEntries(merged.map((e) => [e.key, e]));
    expect(byKey.p.status).toBe('pending');
    expect(byKey.c.status).toBe('conflict');
    expect(byKey.c.detail).toBe('SYNC_CONFLICT');
    expect(byKey.f.status).toBe('failed');
    expect(byKey.f.detail).toBe('boom');
  });

  it('omits a local echo of an already-synced server lot (no duplicates — Req 16.3)', () => {
    const merged = mergePickupHistory(
      [serverPickup({ idempotencyKey: 'key-1' })],
      [localPickup({ idempotencyKey: 'key-1', state: 'APPLIED' })],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].source).toBe('SERVER');
  });

  it('keeps a local entry whose key is not yet on the server', () => {
    const merged = mergePickupHistory(
      [serverPickup({ idempotencyKey: 'server-key' })],
      [localPickup({ idempotencyKey: 'local-key', state: 'PENDING' })],
    );
    expect(merged).toHaveLength(2);
    expect(merged.some((e) => e.source === 'LOCAL' && e.status === 'pending')).toBe(
      true,
    );
  });

  it('borrows a client name from a server row for an id-only local entry', () => {
    const merged = mergePickupHistory(
      [serverPickup({ idempotencyKey: 'server-key', clientName: 'PG Comfort' })],
      [localPickup({ idempotencyKey: 'local-key', clientId: 'client-1' })],
    );
    const local = merged.find((e) => e.source === 'LOCAL');
    expect(local?.clientName).toBe('PG Comfort');
  });

  it('orders entries by recorded timestamp, newest first', () => {
    const merged = mergePickupHistory(
      [
        serverPickup({ lotId: 'old', recordedAt: '2026-06-01T00:00:00.000Z' }),
        serverPickup({ lotId: 'new', recordedAt: '2026-06-30T00:00:00.000Z' }),
      ],
      [localPickup({ idempotencyKey: 'mid', recordedAt: '2026-06-15T00:00:00.000Z' })],
    );
    expect(merged.map((e) => e.recordedAt)).toEqual([
      '2026-06-30T00:00:00.000Z',
      '2026-06-15T00:00:00.000Z',
      '2026-06-01T00:00:00.000Z',
    ]);
  });

  it('falls back to a synthetic key when the server omits an idempotency key', () => {
    const merged = mergePickupHistory([serverPickup({ lotId: 'lot-xyz' })], []);
    expect(merged[0].key).toBe('server:lot-xyz');
  });
});
