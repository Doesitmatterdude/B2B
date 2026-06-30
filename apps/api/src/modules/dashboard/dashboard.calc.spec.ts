import {
  buildAlerts,
  buildRecentActivity,
  computeDashboardKpis,
  countActiveClients,
  countOrdersInProgress,
  countTodayDeliveries,
  countTodayPickups,
  kolkataMonthRangeUtc,
  OUTSTANDING_DUES_PAISE_PLACEHOLDER,
  sumMissingItemsInRange,
  type BlockedLotLike,
  type CountActivityLike,
  type DiscrepancyActivityLike,
  type LotStatusHistoryLike,
} from './dashboard.calc';

/**
 * Unit tests for the pure dashboard KPI / alert / pulse computations
 * (task 24.3*). Each KPI's math is verified against fixture data without a
 * database (the helpers are pure functions over already-fetched rows).
 *
 * Covers Req 17.1 (KPI cards), 17.3 (alert strip + Laundry Pulse), and the
 * Asia/Kolkata month-window math used by Missing Items This Month (Req 24).
 */

describe('dashboard KPI computations (Req 17.1)', () => {
  describe('countActiveClients — Active Clients KPI', () => {
    it('counts only clients with isActive=true', () => {
      const clients = [
        { isActive: true },
        { isActive: false },
        { isActive: true },
        { isActive: true },
      ];
      expect(countActiveClients(clients)).toBe(3);
    });

    it('is 0 for an empty roster', () => {
      expect(countActiveClients([])).toBe(0);
    });
  });

  describe('countTodayPickups / countTodayDeliveries — schedule KPIs', () => {
    const entries = [
      { kind: 'PICKUP' },
      { kind: 'DELIVERY' },
      { kind: 'PICKUP' },
      { kind: 'DELIVERY' },
      { kind: 'DELIVERY' },
    ];

    it('counts PICKUP entries for Today Pickups', () => {
      expect(countTodayPickups(entries)).toBe(2);
    });

    it('counts DELIVERY entries for Today Deliveries', () => {
      expect(countTodayDeliveries(entries)).toBe(3);
    });

    it('is 0 for an empty (or holiday) schedule', () => {
      expect(countTodayPickups([])).toBe(0);
      expect(countTodayDeliveries([])).toBe(0);
    });
  });

  describe('countOrdersInProgress — Orders In Progress KPI', () => {
    it('counts lots whose status is not COMPLETED', () => {
      const lots = [
        { status: 'COLLECTED' as const },
        { status: 'PACKED' as const },
        { status: 'COMPLETED' as const },
        { status: 'DELIVERED' as const },
      ];
      expect(countOrdersInProgress(lots)).toBe(3);
    });

    it('excludes soft-deleted lots defensively', () => {
      const lots = [
        { status: 'COLLECTED' as const, deletedAt: null },
        { status: 'WASHED' as const, deletedAt: new Date() },
      ];
      expect(countOrdersInProgress(lots)).toBe(1);
    });

    it('is 0 when every lot is COMPLETED', () => {
      expect(
        countOrdersInProgress([
          { status: 'COMPLETED' as const },
          { status: 'COMPLETED' as const },
        ]),
      ).toBe(0);
    });
  });

  describe('sumMissingItemsInRange — Missing Items This Month KPI', () => {
    const start = new Date('2024-03-01T00:00:00.000Z');
    const end = new Date('2024-04-01T00:00:00.000Z');

    it('sums MISSING quantities within the half-open window', () => {
      const items = [
        { kind: 'MISSING', quantity: 2, createdAt: new Date('2024-03-05T10:00:00Z') },
        { kind: 'MISSING', quantity: 3, createdAt: new Date('2024-03-20T10:00:00Z') },
      ];
      expect(sumMissingItemsInRange(items, start, end)).toBe(5);
    });

    it('excludes DEFERRED pending items', () => {
      const items = [
        { kind: 'MISSING', quantity: 4, createdAt: new Date('2024-03-10T00:00:00Z') },
        { kind: 'DEFERRED', quantity: 9, createdAt: new Date('2024-03-10T00:00:00Z') },
      ];
      expect(sumMissingItemsInRange(items, start, end)).toBe(4);
    });

    it('excludes items outside the month window (boundary is half-open)', () => {
      const items = [
        // exactly at start -> included
        { kind: 'MISSING', quantity: 1, createdAt: start },
        // exactly at end -> excluded
        { kind: 'MISSING', quantity: 5, createdAt: end },
        // before the window -> excluded
        { kind: 'MISSING', quantity: 7, createdAt: new Date('2024-02-28T23:59:59Z') },
      ];
      expect(sumMissingItemsInRange(items, start, end)).toBe(1);
    });

    it('is 0 when there are no missing items', () => {
      expect(sumMissingItemsInRange([], start, end)).toBe(0);
    });
  });

  describe('kolkataMonthRangeUtc — Asia/Kolkata month window (Req 24)', () => {
    it('returns the UTC instants bounding the local month', () => {
      // 2024-03-15 12:00 IST is well inside March (IST = UTC+05:30).
      const now = new Date('2024-03-15T06:30:00.000Z');
      const { startUtc, endUtc } = kolkataMonthRangeUtc(now);
      // Local midnight 2024-03-01 IST == 2024-02-29T18:30:00Z.
      expect(startUtc.toISOString()).toBe('2024-02-29T18:30:00.000Z');
      // Local midnight 2024-04-01 IST == 2024-03-31T18:30:00Z.
      expect(endUtc.toISOString()).toBe('2024-03-31T18:30:00.000Z');
    });

    it('rolls the year over correctly in December', () => {
      const now = new Date('2024-12-20T00:00:00.000Z');
      const { startUtc, endUtc } = kolkataMonthRangeUtc(now);
      expect(startUtc.toISOString()).toBe('2024-11-30T18:30:00.000Z');
      expect(endUtc.toISOString()).toBe('2024-12-31T18:30:00.000Z');
    });

    it('classifies an instant near UTC-midnight by the local (IST) day', () => {
      // 2024-03-01T00:30:00Z is 2024-03-01 06:00 IST -> March window includes it.
      const now = new Date('2024-03-01T00:30:00.000Z');
      const { startUtc, endUtc } = kolkataMonthRangeUtc(now);
      expect(now >= startUtc && now < endUtc).toBe(true);
    });
  });

  describe('computeDashboardKpis — full aggregation', () => {
    it('assembles all six KPI cards from raw rows', () => {
      const monthStartUtc = new Date('2024-03-01T00:00:00.000Z');
      const monthEndUtc = new Date('2024-04-01T00:00:00.000Z');
      const kpis = computeDashboardKpis({
        clients: [{ isActive: true }, { isActive: true }, { isActive: false }],
        scheduleEntries: [
          { kind: 'PICKUP' },
          { kind: 'DELIVERY' },
          { kind: 'DELIVERY' },
        ],
        lots: [
          { status: 'COLLECTED' },
          { status: 'COMPLETED' },
          { status: 'IRONED' },
        ],
        pendingItems: [
          { kind: 'MISSING', quantity: 6, createdAt: new Date('2024-03-09T00:00:00Z') },
          { kind: 'DEFERRED', quantity: 2, createdAt: new Date('2024-03-09T00:00:00Z') },
        ],
        monthStartUtc,
        monthEndUtc,
      });

      expect(kpis).toEqual({
        activeClients: 2,
        todayPickups: 1,
        todayDeliveries: 2,
        ordersInProgress: 2,
        outstandingDuesPaise: OUTSTANDING_DUES_PAISE_PLACEHOLDER,
        missingItemsThisMonth: 6,
      });
    });

    it('reports Outstanding Dues as the 0 placeholder (billing excluded, Req 23)', () => {
      const kpis = computeDashboardKpis({
        clients: [],
        scheduleEntries: [],
        lots: [],
        pendingItems: [],
        monthStartUtc: new Date('2024-01-01T00:00:00Z'),
        monthEndUtc: new Date('2024-02-01T00:00:00Z'),
      });
      expect(kpis.outstandingDuesPaise).toBe(0);
    });
  });
});

describe('buildAlerts — active Admin_Alert strip (Req 17.3)', () => {
  it('produces one alert per blocked lot', () => {
    const blocked: BlockedLotLike[] = [
      {
        id: 'aaaaaaaa-0000-0000-0000-000000000001',
        clientId: 'cccccccc-0000-0000-0000-000000000001',
        status: 'COLLECTED',
        updatedAt: new Date('2024-03-10T08:00:00.000Z'),
      },
    ];
    const alerts = buildAlerts(blocked);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      id: blocked[0].id,
      lotId: blocked[0].id,
      clientId: blocked[0].clientId,
      status: 'COLLECTED',
      at: '2024-03-10T08:00:00.000Z',
    });
    expect(alerts[0].message).toContain('aaaaaaaa');
  });

  it('is empty when no lots are blocked', () => {
    expect(buildAlerts([])).toEqual([]);
  });
});

describe('buildRecentActivity — Laundry Pulse ticker (Req 17.3, 17.4)', () => {
  const history: LotStatusHistoryLike[] = [
    {
      id: 'h1',
      lotId: 'lot00001-0000-0000-0000-000000000000',
      toStatus: 'WASHED',
      createdAt: new Date('2024-03-10T10:00:00Z'),
    },
  ];
  const discrepancies: DiscrepancyActivityLike[] = [
    {
      id: 'd1',
      lotId: 'lot00002-0000-0000-0000-000000000000',
      kind: 'MISSING',
      quantity: 2,
      createdAt: new Date('2024-03-10T12:00:00Z'),
    },
  ];
  const counts: CountActivityLike[] = [
    {
      id: 'c1',
      lotItemId: 'li000001',
      stage: 'STAGE_2',
      quantity: 5,
      recordedAt: new Date('2024-03-10T11:00:00Z'),
    },
  ];

  it('merges all event types newest-first', () => {
    const feed = buildRecentActivity(history, discrepancies, counts);
    expect(feed.map((a) => a.kind)).toEqual([
      'DISCREPANCY', // 12:00
      'COUNT', // 11:00
      'LOT_STATUS', // 10:00
    ]);
  });

  it('renders friendly messages per event type', () => {
    const feed = buildRecentActivity(history, discrepancies, counts);
    const byKind = Object.fromEntries(feed.map((a) => [a.kind, a.message]));
    expect(byKind.LOT_STATUS).toContain('WASHED');
    expect(byKind.DISCREPANCY).toContain('MISSING x2');
    expect(byKind.COUNT).toContain('Stage 2 count recorded (5)');
  });

  it('truncates to the requested limit', () => {
    const many: LotStatusHistoryLike[] = Array.from({ length: 30 }, (_, i) => ({
      id: `h${i}`,
      lotId: 'lot00003-0000-0000-0000-000000000000',
      toStatus: 'TAGGED',
      createdAt: new Date(Date.UTC(2024, 2, 10, 0, i)),
    }));
    expect(buildRecentActivity(many, [], [], 20)).toHaveLength(20);
  });

  it('is empty when there is no recent activity', () => {
    expect(buildRecentActivity([], [], [])).toEqual([]);
  });
});
