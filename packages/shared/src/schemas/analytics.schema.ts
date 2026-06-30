import { z } from 'zod';

/**
 * Analytics & reporting schemas (Requirement 18). Shared between the API
 * (response shaping + CSV/PDF export) and the web app (TanStack Query response
 * validation + Recharts rendering) so the report contract never drifts.
 *
 * Every report — regardless of subject — is expressed with ONE generic shape:
 * an ordered list of typed {@link ReportColumn}s plus a list of {@link ReportRow}s
 * (a flat `key -> value` record per column). This uniform contract lets a single
 * CSV builder, PDF generator, and chart wrapper serve all seven report types
 * (Req 18.1) without per-type branching, and keeps the CSV builder a pure
 * function over `{ columns, rows }` (testable in isolation — task 25.4).
 */

/** The seven report subjects produced by the analytics module (Req 18.1). */
export const reportType = z.enum([
  'clothes-washed',
  'missing',
  'discrepancies',
  'worker-performance',
  'client-growth',
  'workload-heatmap',
  'tat',
]);
export type ReportType = z.infer<typeof reportType>;

/** All report types, for exhaustive iteration / UI menus. */
export const REPORT_TYPES = reportType.options;

/** Human-readable titles per report type (shared by API title + web menu). */
export const REPORT_TITLES: Readonly<Record<ReportType, string>> = {
  'clothes-washed': 'Total Clothes Washed per Month',
  missing: 'Missing Clothes',
  discrepancies: 'Count Discrepancies',
  'worker-performance': 'Worker Performance',
  'client-growth': 'Client Growth',
  'workload-heatmap': 'Workload Heatmap',
  tat: 'Turnaround Time (TAT)',
};

/** Export formats an Admin may request for a report (Req 18.3). */
export const exportFormat = z.enum(['csv', 'pdf']);
export type ExportFormat = z.infer<typeof exportFormat>;

/** Chart families the report wrapper can render with Recharts. */
export const reportChartKind = z.enum(['bar', 'line', 'heatmap']);
export type ReportChartKind = z.infer<typeof reportChartKind>;

/** A single typed column in a report table. `key` indexes into each row. */
export const reportColumnSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  /** Hint for right-aligning / numeric formatting in the UI. */
  numeric: z.boolean().optional(),
});
export type ReportColumn = z.infer<typeof reportColumnSchema>;

/** A flat report row: each column `key` maps to a string, number, or null. */
export const reportRowSchema = z.record(
  z.union([z.string(), z.number(), z.null()]),
);
export type ReportRow = z.infer<typeof reportRowSchema>;

/**
 * How the web app should chart the rows: which row key is the category/x axis
 * and which numeric key(s) are the series. The heatmap kind additionally reads
 * the `weekday`/`hour` keys directly.
 */
export const reportChartSchema = z.object({
  kind: reportChartKind,
  xKey: z.string().min(1),
  yKeys: z.array(z.string().min(1)).min(1),
});
export type ReportChartSpec = z.infer<typeof reportChartSchema>;

/** `GET /reports/:type` — a fully-shaped, chart-ready, exportable report. */
export const reportSchema = z.object({
  type: reportType,
  title: z.string().min(1),
  /** UTC ISO-8601 instant the report was generated. */
  generatedAt: z.string().min(1),
  columns: z.array(reportColumnSchema).min(1),
  rows: z.array(reportRowSchema),
  chart: reportChartSchema,
});
export type Report = z.infer<typeof reportSchema>;
