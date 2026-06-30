import type { SyncEntryState } from '@/offline/db';

/**
 * Pure merge + status-labeling logic for the delivery-boy pickup history view
 * (Req 8.5, 16.6). Kept free of React / IndexedDB / network so the rules are
 * unit-testable in isolation; the hook (`use-pickup-history.ts`) wires the real
 * data sources into these reducers and the page renders the result.
 *
 * A worker's pickup history is the union of two sources:
 *  - SERVER entries — past Stage 1 pickups already persisted server-side
 *    (fetched best-effort via TanStack Query). These are, by definition, synced.
 *  - LOCAL entries — offline Stage 1 submissions still in the IndexedDB
 *    `countQueue`, surfaced with their sync lifecycle (pending / synced /
 *    conflict / failed) using the same semantics as the sync indicator.
 */

/** The sync status a history row displays (mirrors sync-indicator semantics). */
export type PickupHistoryStatus = 'synced' | 'pending' | 'conflict' | 'failed';

/** A past Stage 1 pickup as returned by the server. */
export interface ServerPickup {
  lotId: string;
  /** Idempotency key the lot was created with, when the server exposes it. */
  idempotencyKey?: string | null;
  clientId: string;
  clientName?: string | null;
  /** Recorded UTC timestamp (ISO-8601) — the lot's `stage1At`. */
  recordedAt: string;
  grandTotal: number;
}

/** A locally-queued offline Stage 1 pickup (from the IndexedDB count queue). */
export interface LocalPickup {
  idempotencyKey: string;
  clientId: string;
  clientName?: string | null;
  /** Recorded UTC timestamp (ISO-8601) captured at submission time. */
  recordedAt: string;
  grandTotal: number;
  state: SyncEntryState;
  /** Error code surfaced for a CONFLICT/FAILED entry, if any. */
  lastError?: string;
}

/** A unified, render-ready history row. */
export interface PickupHistoryEntry {
  /** Stable React key (idempotency key, or `server:<lotId>` when unknown). */
  key: string;
  source: 'SERVER' | 'LOCAL';
  clientId: string;
  clientName: string | null;
  recordedAt: string;
  grandTotal: number;
  status: PickupHistoryStatus;
  /** Optional supporting detail (e.g. the conflict/failure error code). */
  detail?: string;
}

/**
 * Map an offline queue entry's lifecycle state to a history status, reusing the
 * sync-indicator vocabulary (Req 16.6): a queued entry is `pending`, an applied
 * one is `synced`, and the two terminal-but-actionable states surface as
 * `conflict` (server state retained — Req 16.5, 16.8) and `failed` (retries
 * exhausted — Req 16.6).
 */
export function deriveLocalStatus(state: SyncEntryState): PickupHistoryStatus {
  switch (state) {
    case 'APPLIED':
      return 'synced';
    case 'CONFLICT':
      return 'conflict';
    case 'FAILED':
      return 'failed';
    case 'PENDING':
    default:
      return 'pending';
  }
}

/** Visual treatment for a history status badge. */
export interface PickupStatusBadge {
  label: string;
  variant: 'default' | 'secondary' | 'destructive' | 'outline';
}

/** Map a history status to its badge label + variant (shared Badge variants). */
export function pickupStatusBadge(status: PickupHistoryStatus): PickupStatusBadge {
  switch (status) {
    case 'synced':
      return { label: 'Synced', variant: 'secondary' };
    case 'pending':
      return { label: 'Pending', variant: 'outline' };
    case 'conflict':
      return { label: 'Conflict', variant: 'destructive' };
    case 'failed':
      return { label: 'Failed', variant: 'destructive' };
    default:
      return { label: 'Synced', variant: 'secondary' };
  }
}

/** Descending comparator by recorded UTC timestamp (newest first), key tiebreak. */
function byRecordedAtDesc(a: PickupHistoryEntry, b: PickupHistoryEntry): number {
  if (a.recordedAt > b.recordedAt) return -1;
  if (a.recordedAt < b.recordedAt) return 1;
  if (a.key < b.key) return -1;
  if (a.key > b.key) return 1;
  return 0;
}

/**
 * Merge the server-side and locally-queued pickups into one history list
 * (Req 8.5, 16.6).
 *
 * Rules:
 *  - Server entries are authoritative and always shown as `synced`.
 *  - A local entry is OMITTED when a server entry already represents the same
 *    idempotency key — the synced lot supersedes its queue echo, so an applied
 *    offline pickup never appears twice (idempotence — Req 16.3, 16.4).
 *  - All other local entries are shown with their derived sync status so a
 *    worker can see what is still pending, conflicted, or failed.
 *  - A local entry missing a client name borrows one from a server entry for the
 *    same client when available (offline submissions only carry the client id).
 *  - The list is ordered by recorded UTC timestamp, newest first.
 */
export function mergePickupHistory(
  server: readonly ServerPickup[],
  local: readonly LocalPickup[],
): PickupHistoryEntry[] {
  const serverKeys = new Set(
    server
      .map((s) => s.idempotencyKey)
      .filter((k): k is string => typeof k === 'string' && k.length > 0),
  );

  // Fallback client-name lookup so local (id-only) rows can show a name.
  const nameByClient = new Map<string, string>();
  for (const s of server) {
    if (s.clientName && !nameByClient.has(s.clientId)) {
      nameByClient.set(s.clientId, s.clientName);
    }
  }

  const rows: PickupHistoryEntry[] = [];

  for (const s of server) {
    rows.push({
      key:
        s.idempotencyKey && s.idempotencyKey.length > 0
          ? s.idempotencyKey
          : `server:${s.lotId}`,
      source: 'SERVER',
      clientId: s.clientId,
      clientName: s.clientName ?? null,
      recordedAt: s.recordedAt,
      grandTotal: s.grandTotal,
      status: 'synced',
    });
  }

  for (const l of local) {
    // Skip a local echo of an already-synced server lot (no duplicates).
    if (serverKeys.has(l.idempotencyKey)) continue;
    const status = deriveLocalStatus(l.state);
    rows.push({
      key: l.idempotencyKey,
      source: 'LOCAL',
      clientId: l.clientId,
      clientName: l.clientName ?? nameByClient.get(l.clientId) ?? null,
      recordedAt: l.recordedAt,
      grandTotal: l.grandTotal,
      status,
      detail:
        status === 'conflict' || status === 'failed' ? l.lastError : undefined,
    });
  }

  return rows.sort(byRecordedAtDesc);
}
