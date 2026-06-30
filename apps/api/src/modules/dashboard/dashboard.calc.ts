import {
  kolkataWallClockToUtc,
  toKolkataWallClock,
  toUtcIso,
  type DashboardAlert,
  type DashboardKpis,
  type LotStatus,
  type PulseActivity,
} from '@bls/shared';

/**
 * Pure dashboard KPI / alert / pulse computations (Requirement 17).
 *
 * Every function here is a deterministic pure function over already-fetched
 * rows: it performs NO database access and has NO NestJS dependencies. The
 * {@link DashboardService} fetches the raw rows inside a tenant-scoped
 * transaction and hands them to these helpers, which keeps the KPI math
 * unit-testable against fixtures without a database (task 24.3).
 */

/**
 * Outstanding Dues KPI value (Req 17.1).
 *
 * PLACEHOLDER: fixed at 0 because billing / invoicing is explicitly excluded
 * from this build (Req 23). When the billing module is added it will replace
 * this constant with the real sum of unpaid invoice balances (in paise); the
 * KPI contract already carries the field so that change is non-breaking.
 */
export const OUTSTANDING_DUES_PAISE_PLACEHOLDER = 0;

/** A schedule entry as far as the pickup/delivery counters care about it. */
export interface ScheduleEntryLike {
  kind: string;
}

/** A lot row as far as the orders-in-progress counter cares about it. */
export interface LotStatusLike {
  status: LotStatus;
  deletedAt?: Date | null;
}

/** A pending item as far as the missing-items-this-month sum cares about it. */
export interface PendingItemLike {
  kind: string;
  quantity: number;
  createdAt: Date;
}

/** Count of clients that are currently active (Req 17.1 — Active Clients). */
export function countActiveClients(clients: { isActive: boolean }[]): number {
  return clients.filter((c) => c.isActive).length;
}

/** Count of PICKUP entries on the given schedule day (Req 17.1 — Today Pickups). */
export function countTodayPickups(entries: ScheduleEntryLike[]): number {
  return entries.filter((e) => e.kind === 'PICKUP').length;
}

/** Count of DELIVERY entries on the given schedule day (Req 17.1 — Today Deliveries). */
export function countTodayDeliveries(entries: ScheduleEntryLike[]): number {
  return entries.filter((e) => e.kind === 'DELIVERY').length;
}

/**
 * Count of lots still in progress: any lot whose status is not COMPLETED and
 * which has not been soft-deleted (Req 17.1 — Orders In Progress). The
 * `deletedAt` guard makes the function correct even if callers pass unfiltered
 * rows.
 */
export function countOrdersInProgress(lots: LotStatusLike[]): number {
  return lots.filter((l) => l.status !== 'COMPLETED' && l.deletedAt == null)
    .length;
}

/**
 * Sum of MISSING pending-item quantities whose `createdAt` falls in the
 * half-open UTC window `[startUtc, endUtc)` (Req 17.1 — Missing Items This
 * Month). DEFERRED pending items are excluded; only genuinely missing items are
 * counted.
 */
export function sumMissingItemsInRange(
  items: PendingItemLike[],
  startUtc: Date,
  endUtc: Date,
): number {
  return items
    .filter(
      (i) =>
        i.kind === 'MISSING' &&
        i.createdAt >= startUtc &&
        i.createdAt < endUtc,
    )
    .reduce((sum, i) => sum + i.quantity, 0);
}

/**
 * The half-open UTC window `[startUtc, endUtc)` covering the current calendar
 * month in Asia/Kolkata (the business timezone, Req 24). The start is midnight
 * on the 1st (Kolkata wall-clock) and the end is midnight on the 1st of the next
 * month, both converted back to the UTC instants stored in the database.
 */
export function kolkataMonthRangeUtc(now: Date): {
  startUtc: Date;
  endUtc: Date;
} {
  const wall = toKolkataWallClock(now);
  const startUtc = kolkataWallClockToUtc({
    year: wall.year,
    month: wall.month,
    day: 1,
    hour: 0,
    minute: 0,
    second: 0,
  });
  const next =
    wall.month === 12
      ? { year: wall.year + 1, month: 1 }
      : { year: wall.year, month: wall.month + 1 };
  const endUtc = kolkataWallClockToUtc({
    year: next.year,
    month: next.month,
    day: 1,
    hour: 0,
    minute: 0,
    second: 0,
  });
  return { startUtc, endUtc };
}

/** The raw rows the KPI aggregator reduces into the six dashboard KPI cards. */
export interface DashboardKpiInput {
  clients: { isActive: boolean }[];
  scheduleEntries: ScheduleEntryLike[];
  lots: LotStatusLike[];
  pendingItems: PendingItemLike[];
  monthStartUtc: Date;
  monthEndUtc: Date;
}

/** Compute all six KPI cards from already-fetched rows (Req 17.1). */
export function computeDashboardKpis(input: DashboardKpiInput): DashboardKpis {
  return {
    activeClients: countActiveClients(input.clients),
    todayPickups: countTodayPickups(input.scheduleEntries),
    todayDeliveries: countTodayDeliveries(input.scheduleEntries),
    ordersInProgress: countOrdersInProgress(input.lots),
    outstandingDuesPaise: OUTSTANDING_DUES_PAISE_PLACEHOLDER,
    missingItemsThisMonth: sumMissingItemsInRange(
      input.pendingItems,
      input.monthStartUtc,
      input.monthEndUtc,
    ),
  };
}

/** A blocked-lot row used to build the active Admin_Alert strip (Req 17.3). */
export interface BlockedLotLike {
  id: string;
  clientId: string;
  status: LotStatus;
  updatedAt: Date;
}

/** Short, stable lot reference for human-readable messages. */
function shortId(id: string): string {
  return id.slice(0, 8);
}

/**
 * Build the active Admin_Alert strip from currently-blocked lots (Req 17.3).
 * Each lot held by an unacknowledged discrepancy (Req 12.3) becomes one alert.
 */
export function buildAlerts(blockedLots: BlockedLotLike[]): DashboardAlert[] {
  return blockedLots.map((lot) => ({
    id: lot.id,
    lotId: lot.id,
    clientId: lot.clientId,
    status: lot.status,
    message: `Lot ${shortId(lot.id)} blocked by an unacknowledged discrepancy`,
    at: toUtcIso(lot.updatedAt),
  }));
}

/** A recent lot status transition feeding the pulse ticker. */
export interface LotStatusHistoryLike {
  id: string;
  lotId: string;
  toStatus: LotStatus;
  createdAt: Date;
}

/** A recent discrepancy feeding the pulse ticker. */
export interface DiscrepancyActivityLike {
  id: string;
  lotId: string;
  kind: string;
  quantity: number;
  createdAt: Date;
}

/** A recent count entry feeding the pulse ticker. */
export interface CountActivityLike {
  id: string;
  lotItemId: string;
  stage: string;
  quantity: number;
  recordedAt: Date;
}

/** Default number of items shown on the Laundry Pulse ticker. */
export const PULSE_LIMIT = 20;

/** Render a `CountStage` enum value (e.g. STAGE_2) as a friendly "Stage 2". */
function friendlyStage(stage: string): string {
  return stage.replace('STAGE_', 'Stage ');
}

/**
 * Merge recent lot-status transitions, discrepancies, and count entries into a
 * single newest-first activity feed for the Laundry Pulse ticker (Req 17.3,
 * 17.4), truncated to `limit` items. Ties on timestamp are broken by id so the
 * ordering is deterministic.
 */
export function buildRecentActivity(
  history: LotStatusHistoryLike[],
  discrepancies: DiscrepancyActivityLike[],
  counts: CountActivityLike[],
  limit: number = PULSE_LIMIT,
): PulseActivity[] {
  const items: (PulseActivity & { ts: number })[] = [];

  for (const h of history) {
    items.push({
      id: h.id,
      kind: 'LOT_STATUS',
      lotId: h.lotId,
      message: `Lot ${shortId(h.lotId)} moved to ${h.toStatus}`,
      at: toUtcIso(h.createdAt),
      ts: h.createdAt.getTime(),
    });
  }
  for (const d of discrepancies) {
    items.push({
      id: d.id,
      kind: 'DISCREPANCY',
      lotId: d.lotId,
      message: `Lot ${shortId(d.lotId)}: ${d.kind} x${d.quantity}`,
      at: toUtcIso(d.createdAt),
      ts: d.createdAt.getTime(),
    });
  }
  for (const c of counts) {
    items.push({
      id: c.id,
      kind: 'COUNT',
      lotId: null,
      message: `${friendlyStage(c.stage)} count recorded (${c.quantity})`,
      at: toUtcIso(c.recordedAt),
      ts: c.recordedAt.getTime(),
    });
  }

  items.sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : a.id.localeCompare(b.id)));

  return items.slice(0, limit).map(({ ts: _ts, ...activity }) => activity);
}
