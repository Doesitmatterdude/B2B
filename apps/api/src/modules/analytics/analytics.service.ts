import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  REPORT_TITLES,
  reportSchema,
  type Report,
  type ReportRow,
  type ReportType,
} from '@bls/shared';
import { ContextService } from '../../prisma/context.service';
import type { AuthPrincipal } from '../auth/auth-user.lookup';
import { RbacService } from '../rbac/rbac.service';
import { TenancyService } from '../tenancy/tenancy.service';

/**
 * One aggregated bucket keyed by `(day, clientId, bagId)`. The four daily
 * metrics (Req 18.2) are merged here from their separate source aggregates;
 * absent metrics stay `undefined` and are persisted as the column default.
 */
interface RollupBucket {
  day: Date;
  clientId: string | null;
  bagId: string | null;
  clothesWashed?: number;
  missingItems?: number;
  discrepancies?: number;
  avgTatSeconds?: number;
}

/** Shape of a `(day, clientId, bagId)` row returned by an aggregation query. */
interface AggKeyRow {
  day: Date;
  clientId: string | null;
  bagId: string | null;
}

/** Result of one scheduled rollup pass for a tenant (used for logging/tests). */
export interface RollupResult {
  /** The watermark the pass started from (`null` on first ever run). */
  since: Date | null;
  /** Number of `(day, clientId, bagId)` buckets written/updated this pass. */
  buckets: number;
}

/**
 * Analytics service (Requirement 18). Two responsibilities:
 *
 *  1. {@link runDailyRollup} — the INCREMENTAL daily rollup invoked by the
 *     repeatable BullMQ job ({@link RollupProcessor}). It processes only the
 *     delta since the last watermark (the max `day` already rolled up), computes
 *     the four daily metrics with hand-written raw SQL via Prisma `$queryRaw`,
 *     and idempotently upserts one `AnalyticsDailyRollup` row per
 *     `(tenantId, day, clientId, bagId)` bucket so re-running is safe (Req 18.2,
 *     25.4).
 *
 *  2. {@link getReport} — builds the seven Admin reports (Req 18.1) by reading
 *     the rollups (clothes washed / missing / discrepancies / TAT) or live
 *     operational tables (worker performance / client growth / workload heatmap)
 *     into the generic, chart-ready, exportable {@link Report} contract.
 *
 * Every data access runs inside `ContextService.runInContext` so role-aware
 * Postgres RLS scopes reads to the Operator Tenant. The rollup runs under an
 * ADMIN system context per tenant (tenant-only policy → aggregates across every
 * client), exactly like the outbox relay. The report endpoints additionally
 * re-check the `REPORT_VIEW` capability via {@link RbacService}.
 */
@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  constructor(
    private readonly context: ContextService,
    private readonly tenancy: TenancyService,
    private readonly rbac: RbacService,
  ) {}

  // ── Incremental scheduled rollup (Req 18.2, 25.4) ──────────────────────────

  /**
   * Run the incremental daily rollup for one tenant under an ADMIN system
   * context. Reads the watermark (max `day` already rolled up), aggregates only
   * source rows on/after that day, and idempotently upserts each computed
   * bucket. Reprocessing the watermark day is intentional and safe: the upsert
   * is per-bucket idempotent, so a re-run converges to identical state.
   */
  async runDailyRollup(tenantId: string): Promise<RollupResult> {
    return this.context.runInContext(
      { tenantId, role: 'ADMIN' },
      async (tx) => {
        const since = await this.readWatermark(tx);
        // `null` watermark → process all history; use the epoch as a lower bound.
        const from = since ?? new Date(0);

        const buckets = await this.aggregateSince(tx, from);
        for (const bucket of buckets) {
          await this.upsertBucket(tx, tenantId, bucket);
        }

        this.logger.debug(
          `rollup tenant=${tenantId} since=${since?.toISOString() ?? 'ALL'} buckets=${buckets.length}`,
        );
        return { since, buckets: buckets.length };
      },
    );
  }

  /** The rollup watermark: the latest `day` already aggregated for the tenant. */
  private async readWatermark(
    tx: Prisma.TransactionClient,
  ): Promise<Date | null> {
    const rows = await tx.$queryRaw<{ max: Date | null }[]>`
      SELECT MAX("day") AS max FROM "AnalyticsDailyRollup"
    `;
    return rows[0]?.max ?? null;
  }

  /**
   * Compute every `(day, clientId, bagId)` bucket whose source rows fall on/after
   * `from`, merging the four metric aggregates. Each aggregate is a hand-written,
   * parameterized `$queryRaw`; RLS (set by `runInContext`) scopes them to the
   * tenant, so no explicit `tenantId` predicate is needed.
   */
  private async aggregateSince(
    tx: Prisma.TransactionClient,
    from: Date,
  ): Promise<RollupBucket[]> {
    // Clothes washed: Stage 3 (packed) per-item counts, by day/client/bag.
    const washed = await tx.$queryRaw<
      (AggKeyRow & { clothesWashed: number })[]
    >`
      SELECT date_trunc('day', ce."recordedAt") AS day,
             ce."clientId" AS "clientId",
             li."bagId"    AS "bagId",
             COALESCE(SUM(ce.quantity), 0)::int AS "clothesWashed"
      FROM "CountEntry" ce
      JOIN "LotItem" li ON li.id = ce."lotItemId"
      WHERE ce.stage = 'STAGE_3'
        AND ce."supersededById" IS NULL
        AND ce."deletedAt" IS NULL
        AND li."deletedAt" IS NULL
        AND ce."recordedAt" >= ${from}
      GROUP BY 1, 2, 3
    `;

    // Missing items: MISSING pending-item quantities, by day/client/bag.
    const missing = await tx.$queryRaw<
      (AggKeyRow & { missingItems: number })[]
    >`
      SELECT date_trunc('day', "createdAt") AS day,
             "clientId" AS "clientId",
             "bagId"    AS "bagId",
             COALESCE(SUM(quantity), 0)::int AS "missingItems"
      FROM "PendingItem"
      WHERE kind = 'MISSING'
        AND "deletedAt" IS NULL
        AND "createdAt" >= ${from}
      GROUP BY 1, 2, 3
    `;

    // Discrepancies: count of recorded discrepancies, by day/client/bag.
    const discrepancies = await tx.$queryRaw<
      (AggKeyRow & { discrepancies: number })[]
    >`
      SELECT date_trunc('day', "createdAt") AS day,
             "clientId" AS "clientId",
             "bagId"    AS "bagId",
             COUNT(*)::int AS "discrepancies"
      FROM "Discrepancy"
      WHERE "deletedAt" IS NULL
        AND "createdAt" >= ${from}
      GROUP BY 1, 2, 3
    `;

    // Average TAT: completed lots, seconds between Stage 1 and completion, by
    // day/client. TAT is a lot-level metric, so it has no bag dimension.
    const tat = await tx.$queryRaw<
      (AggKeyRow & { avgTatSeconds: number })[]
    >`
      SELECT date_trunc('day', "completedAt") AS day,
             "clientId" AS "clientId",
             NULL::uuid AS "bagId",
             ROUND(AVG(EXTRACT(EPOCH FROM ("completedAt" - "stage1At"))))::int
               AS "avgTatSeconds"
      FROM "Lot"
      WHERE "completedAt" IS NOT NULL
        AND "stage1At" IS NOT NULL
        AND "deletedAt" IS NULL
        AND "completedAt" >= ${from}
      GROUP BY 1, 2, 3
    `;

    const merged = new Map<string, RollupBucket>();
    const keyOf = (r: AggKeyRow): string =>
      `${new Date(r.day).toISOString()}|${r.clientId ?? ''}|${r.bagId ?? ''}`;
    const upsert = (r: AggKeyRow): RollupBucket => {
      const key = keyOf(r);
      let bucket = merged.get(key);
      if (!bucket) {
        bucket = { day: new Date(r.day), clientId: r.clientId, bagId: r.bagId };
        merged.set(key, bucket);
      }
      return bucket;
    };

    for (const r of washed) upsert(r).clothesWashed = r.clothesWashed;
    for (const r of missing) upsert(r).missingItems = r.missingItems;
    for (const r of discrepancies) upsert(r).discrepancies = r.discrepancies;
    for (const r of tat) upsert(r).avgTatSeconds = r.avgTatSeconds;

    return [...merged.values()];
  }

  /**
   * Idempotently write one bucket. A `(tenantId, day, clientId, bagId)` match
   * (null-aware) is updated in place; otherwise a new row is created. This makes
   * re-running a day's rollup converge rather than duplicate, even though the
   * compound unique index treats NULL `clientId`/`bagId` as distinct.
   */
  private async upsertBucket(
    tx: Prisma.TransactionClient,
    tenantId: string,
    bucket: RollupBucket,
  ): Promise<void> {
    const existing = await tx.analyticsDailyRollup.findFirst({
      where: {
        tenantId,
        day: bucket.day,
        clientId: bucket.clientId,
        bagId: bucket.bagId,
      },
      select: { id: true },
    });

    const data = {
      clothesWashed: bucket.clothesWashed ?? 0,
      missingItems: bucket.missingItems ?? 0,
      discrepancies: bucket.discrepancies ?? 0,
      avgTatSeconds: bucket.avgTatSeconds ?? null,
    };

    if (existing) {
      await tx.analyticsDailyRollup.update({ where: { id: existing.id }, data });
      return;
    }
    await tx.analyticsDailyRollup.create({
      data: {
        tenantId,
        day: bucket.day,
        clientId: bucket.clientId,
        bagId: bucket.bagId,
        ...data,
      },
    });
  }

  // ── Reports (Req 18.1) ─────────────────────────────────────────────────────

  /** Build one Admin report, validated against the shared `@bls/shared` schema. */
  async getReport(
    principal: AuthPrincipal | undefined,
    type: ReportType,
  ): Promise<Report> {
    const ctx = this.tenancy.resolveContext(principal);
    this.rbac.assertCan(ctx.role, 'REPORT_VIEW');

    const report = await this.context.runInContext(ctx, (tx) =>
      this.buildReport(tx, type),
    );
    return reportSchema.parse(report);
  }

  private async buildReport(
    tx: Prisma.TransactionClient,
    type: ReportType,
  ): Promise<Report> {
    switch (type) {
      case 'clothes-washed':
        return this.monthlyRollupReport(
          tx,
          type,
          'clothesWashed',
          'Clothes Washed',
          'line',
        );
      case 'missing':
        return this.monthlyRollupReport(
          tx,
          type,
          'missingItems',
          'Missing Items',
          'bar',
        );
      case 'discrepancies':
        return this.monthlyRollupReport(
          tx,
          type,
          'discrepancies',
          'Discrepancies',
          'bar',
        );
      case 'tat':
        return this.tatReport(tx);
      case 'worker-performance':
        return this.workerPerformanceReport(tx);
      case 'client-growth':
        return this.clientGrowthReport(tx);
      case 'workload-heatmap':
        return this.workloadHeatmapReport(tx);
    }
  }

  /** Sum a single rollup metric by UTC month into a `{ month, <metric> }` table. */
  private async monthlyRollupReport(
    tx: Prisma.TransactionClient,
    type: ReportType,
    column: 'clothesWashed' | 'missingItems' | 'discrepancies',
    label: string,
    chart: 'bar' | 'line',
  ): Promise<Report> {
    const rows = await tx.$queryRaw<{ month: string; value: number }[]>`
      SELECT to_char(date_trunc('month', "day"), 'YYYY-MM') AS month,
             COALESCE(SUM(${Prisma.raw(`"${column}"`)}), 0)::int AS value
      FROM "AnalyticsDailyRollup"
      GROUP BY 1
      ORDER BY 1
    `;
    const reportRows: ReportRow[] = rows.map((r) => ({
      month: r.month,
      [column]: r.value,
    }));
    return this.shape(type, [colMonth(), col(column, label, true)], reportRows, {
      kind: chart,
      xKey: 'month',
      yKeys: [column],
    });
  }

  /** Average TAT (seconds) by UTC month from the rollups. */
  private async tatReport(tx: Prisma.TransactionClient): Promise<Report> {
    const rows = await tx.$queryRaw<{ month: string; avg: number | null }[]>`
      SELECT to_char(date_trunc('month', "day"), 'YYYY-MM') AS month,
             ROUND(AVG("avgTatSeconds"))::int AS avg
      FROM "AnalyticsDailyRollup"
      WHERE "avgTatSeconds" IS NOT NULL
      GROUP BY 1
      ORDER BY 1
    `;
    const reportRows: ReportRow[] = rows.map((r) => ({
      month: r.month,
      avgTatSeconds: r.avg ?? 0,
      avgTatHours: r.avg != null ? Math.round((r.avg / 3600) * 100) / 100 : 0,
    }));
    return this.shape(
      'tat',
      [
        colMonth(),
        col('avgTatSeconds', 'Avg TAT (s)', true),
        col('avgTatHours', 'Avg TAT (h)', true),
      ],
      reportRows,
      { kind: 'line', xKey: 'month', yKeys: ['avgTatHours'] },
    );
  }

  /** Per-worker count-entry volume from the live CountEntry table. */
  private async workerPerformanceReport(
    tx: Prisma.TransactionClient,
  ): Promise<Report> {
    const rows = await tx.$queryRaw<
      { worker: string; entries: number; quantity: number }[]
    >`
      SELECT u.name AS worker,
             COUNT(*)::int AS entries,
             COALESCE(SUM(ce.quantity), 0)::int AS quantity
      FROM "CountEntry" ce
      JOIN "User" u ON u.id = ce."recordedByUserId"
      WHERE ce."deletedAt" IS NULL
        AND ce."supersededById" IS NULL
        AND u."deletedAt" IS NULL
      GROUP BY u.id, u.name
      ORDER BY entries DESC, worker ASC
    `;
    const reportRows: ReportRow[] = rows.map((r) => ({
      worker: r.worker,
      entries: r.entries,
      quantity: r.quantity,
    }));
    return this.shape(
      'worker-performance',
      [
        col('worker', 'Worker'),
        col('entries', 'Count Entries', true),
        col('quantity', 'Items Counted', true),
      ],
      reportRows,
      { kind: 'bar', xKey: 'worker', yKeys: ['entries'] },
    );
  }

  /** New + cumulative clients by Asia/Kolkata month from the live Client table. */
  private async clientGrowthReport(
    tx: Prisma.TransactionClient,
  ): Promise<Report> {
    const rows = await tx.$queryRaw<{ month: string; newClients: number }[]>`
      SELECT to_char(
               date_trunc('month', "createdAt" AT TIME ZONE 'Asia/Kolkata'),
               'YYYY-MM'
             ) AS month,
             COUNT(*)::int AS "newClients"
      FROM "Client"
      WHERE "deletedAt" IS NULL
      GROUP BY 1
      ORDER BY 1
    `;
    let running = 0;
    const reportRows: ReportRow[] = rows.map((r) => {
      running += r.newClients;
      return {
        month: r.month,
        newClients: r.newClients,
        totalClients: running,
      };
    });
    return this.shape(
      'client-growth',
      [
        colMonth(),
        col('newClients', 'New Clients', true),
        col('totalClients', 'Total Clients', true),
      ],
      reportRows,
      { kind: 'line', xKey: 'month', yKeys: ['totalClients'] },
    );
  }

  /** Count-entry volume by Asia/Kolkata weekday × hour for a workload heatmap. */
  private async workloadHeatmapReport(
    tx: Prisma.TransactionClient,
  ): Promise<Report> {
    const rows = await tx.$queryRaw<
      { weekday: number; hour: number; count: number }[]
    >`
      SELECT EXTRACT(DOW FROM ("recordedAt" AT TIME ZONE 'Asia/Kolkata'))::int
               AS weekday,
             EXTRACT(HOUR FROM ("recordedAt" AT TIME ZONE 'Asia/Kolkata'))::int
               AS hour,
             COUNT(*)::int AS count
      FROM "CountEntry"
      WHERE "deletedAt" IS NULL
        AND "supersededById" IS NULL
      GROUP BY 1, 2
      ORDER BY 1, 2
    `;
    const reportRows: ReportRow[] = rows.map((r) => ({
      weekday: WEEKDAYS[r.weekday] ?? String(r.weekday),
      hour: r.hour,
      count: r.count,
    }));
    return this.shape(
      'workload-heatmap',
      [
        col('weekday', 'Weekday'),
        col('hour', 'Hour', true),
        col('count', 'Count Entries', true),
      ],
      reportRows,
      { kind: 'heatmap', xKey: 'hour', yKeys: ['count'] },
    );
  }

  /** Assemble the generic report envelope with a UTC generation timestamp. */
  private shape(
    type: ReportType,
    columns: Report['columns'],
    rows: ReportRow[],
    chart: Report['chart'],
  ): Report {
    return {
      type,
      title: REPORT_TITLES[type],
      generatedAt: new Date().toISOString(),
      columns,
      rows,
      chart,
    };
  }
}

/** Asia/Kolkata weekday labels indexed by Postgres `DOW` (0 = Sunday). */
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Column helpers keep the report builders terse and consistent. */
function col(key: string, label: string, numeric = false): Report['columns'][number] {
  return numeric ? { key, label, numeric: true } : { key, label };
}
function colMonth(): Report['columns'][number] {
  return { key: 'month', label: 'Month' };
}
