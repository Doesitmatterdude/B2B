import { useState } from 'react';
import {
  REPORT_TITLES,
  REPORT_TYPES,
  type ExportFormat,
  type Report,
  type ReportType,
} from '@bls/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ReportChart } from '@/components/charts/ReportChart';
import { cn } from '@/lib/cn';
import { downloadReportExport, useReport } from './use-reports';

/**
 * Admin analytics & reporting page (Req 18). Lets an Admin pick one of the seven
 * report types (Req 18.1), renders it as a Recharts chart plus a data table from
 * the daily rollups / live operational data, and exports the current report as a
 * CSV or PDF file (Req 18.3).
 *
 * Data is fetched via TanStack Query ({@link useReport}) and validated with the
 * shared `@bls/shared` schema so the API and web app never drift.
 */
export function ReportsPage() {
  const [type, setType] = useState<ReportType>('clothes-washed');
  const { data, isLoading, isError, error, refetch } = useReport(type);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const onExport = async (fmt: ExportFormat) => {
    setExportError(null);
    setExporting(fmt);
    try {
      await downloadReportExport(type, fmt);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-4 p-4" data-testid="reports-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">Reports</h1>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!data || exporting !== null}
            data-testid="report-export-csv"
            onClick={() => void onExport('csv')}
          >
            {exporting === 'csv' ? 'Exporting…' : 'Export CSV'}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!data || exporting !== null}
            data-testid="report-export-pdf"
            onClick={() => void onExport('pdf')}
          >
            {exporting === 'pdf' ? 'Exporting…' : 'Export PDF'}
          </Button>
        </div>
      </div>

      <ReportTypeTabs value={type} onChange={setType} />

      {exportError ? (
        <p className="text-sm text-destructive">{exportError}</p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{data?.title ?? REPORT_TITLES[type]}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4" data-testid="report-content">
          {isLoading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Loading report…
            </p>
          ) : isError || !data ? (
            <div className="space-y-3 py-8 text-center">
              <p className="text-sm text-destructive">
                Could not load this report
                {error instanceof Error ? `: ${error.message}` : '.'}
              </p>
              <Button size="sm" variant="outline" onClick={() => void refetch()}>
                Retry
              </Button>
            </div>
          ) : (
            <>
              <ReportChart report={data} />
              <ReportTable report={data} />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Report-type selector rendered as a horizontal pill tab bar. */
function ReportTypeTabs({
  value,
  onChange,
}: {
  value: ReportType;
  onChange: (type: ReportType) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="tablist" aria-label="Report type">
      {REPORT_TYPES.map((type) => (
        <button
          key={type}
          type="button"
          role="tab"
          aria-selected={value === type}
          data-testid={`report-tab-${type}`}
          onClick={() => onChange(type)}
          className={cn(
            'rounded-full px-3 py-1.5 text-xs font-medium',
            value === type
              ? 'bg-primary text-primary-foreground'
              : 'bg-secondary text-secondary-foreground hover:bg-secondary/70',
          )}
        >
          {REPORT_TITLES[type]}
        </button>
      ))}
    </div>
  );
}

/** Raw data table backing the chart — also the exact rows that get exported. */
function ReportTable({ report }: { report: Report }) {
  if (report.rows.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            {report.columns.map((col) => (
              <th
                key={col.key}
                className={cn('p-2 font-medium', col.numeric && 'text-right')}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.rows.map((row, i) => (
            <tr key={i} className="border-b last:border-0">
              {report.columns.map((col) => {
                const value = row[col.key];
                return (
                  <td
                    key={col.key}
                    className={cn(
                      'p-2 tabular-nums',
                      col.numeric && 'text-right',
                    )}
                  >
                    {value === null || value === undefined ? '—' : String(value)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
