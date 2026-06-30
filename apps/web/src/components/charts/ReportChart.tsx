import type { Report } from '@bls/shared';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

/**
 * Generic Recharts wrapper for the analytics reports (Req 18.1). It reads the
 * `chart` hint on the shared {@link Report} contract — which row key is the
 * x axis and which numeric key(s) are the series — and renders the matching
 * chart family, so a single component serves all report types without per-type
 * branching.
 *
 *  - `line`    → trend reports (clothes washed, TAT, client growth)
 *  - `bar`     → categorical reports (missing, discrepancies, worker performance)
 *  - `heatmap` → weekday × hour workload grid (rendered as a coloured table,
 *                which Recharts does not provide natively)
 */
export function ReportChart({ report }: { report: Report }) {
  if (report.rows.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">
        No data for this report yet.
      </p>
    );
  }

  if (report.chart.kind === 'heatmap') {
    return <WorkloadHeatmap report={report} />;
  }

  const { xKey, yKeys } = report.chart;
  // Recharts needs plain objects keyed by string; rows already are.
  const data = report.rows as Array<Record<string, string | number | null>>;

  return (
    <ResponsiveContainer width="100%" height={320}>
      {report.chart.kind === 'line' ? (
        <LineChart data={data} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
          <XAxis dataKey={xKey} tick={{ fontSize: 12 }} />
          <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
          <Tooltip />
          {yKeys.map((key, i) => (
            <Line
              key={key}
              type="monotone"
              dataKey={key}
              stroke={SERIES_COLORS[i % SERIES_COLORS.length]}
              strokeWidth={2}
              dot={false}
            />
          ))}
        </LineChart>
      ) : (
        <BarChart data={data} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
          <XAxis dataKey={xKey} tick={{ fontSize: 12 }} />
          <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
          <Tooltip />
          {yKeys.map((key, i) => (
            <Bar
              key={key}
              dataKey={key}
              fill={SERIES_COLORS[i % SERIES_COLORS.length]}
              radius={[4, 4, 0, 0]}
            >
              {yKeys.length === 1
                ? data.map((_, idx) => (
                    <Cell key={idx} fill={SERIES_COLORS[0]} />
                  ))
                : null}
            </Bar>
          ))}
        </BarChart>
      )}
    </ResponsiveContainer>
  );
}

/** Render the weekday × hour workload report as a colour-graded grid. */
function WorkloadHeatmap({ report }: { report: Report }) {
  const cells = report.rows as Array<{
    weekday: string;
    hour: number;
    count: number;
  }>;
  const max = Math.max(1, ...cells.map((c) => Number(c.count) || 0));
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const byKey = new Map<string, number>();
  for (const c of cells) byKey.set(`${c.weekday}-${c.hour}`, Number(c.count) || 0);

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[10px]">
        <thead>
          <tr>
            <th className="p-1 text-left font-medium text-muted-foreground" />
            {Array.from({ length: 24 }, (_, h) => (
              <th key={h} className="p-1 font-normal text-muted-foreground">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weekdays.map((day) => (
            <tr key={day}>
              <td className="p-1 font-medium text-muted-foreground">{day}</td>
              {Array.from({ length: 24 }, (_, h) => {
                const value = byKey.get(`${day}-${h}`) ?? 0;
                const intensity = value / max;
                return (
                  <td
                    key={h}
                    title={`${day} ${h}:00 — ${value}`}
                    className="h-5 w-5 rounded-sm text-center"
                    style={{
                      backgroundColor:
                        value === 0
                          ? 'transparent'
                          : `rgba(37, 99, 235, ${0.15 + intensity * 0.85})`,
                    }}
                  >
                    {value > 0 ? value : ''}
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

/** Palette reused across chart series (matches the client-type accent hues). */
const SERIES_COLORS = ['#2563eb', '#0d9488', '#f59e0b', '#dc2626', '#7c3aed'];
