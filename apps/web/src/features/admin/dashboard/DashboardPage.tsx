import {
  formatInr,
  type DashboardAlert,
  type DashboardKpis,
  type DayRoute,
  type ScheduleEntry,
} from '@bls/shared';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Ticker } from './Ticker';
import { useDashboard } from './use-dashboard';

/** A single KPI card showing a label and its current value (Req 17.1). */
function KpiCard({ label, value }: { label: string; value: string }) {
  return (
    <Card data-testid="kpi-card" aria-label={label}>
      <CardHeader className="pb-2">
        <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {label}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-2xl font-semibold tabular-nums">{value}</p>
      </CardContent>
    </Card>
  );
}

/** The six KPI cards across the top of the dashboard (Req 17.1). */
function KpiGrid({ kpis }: { kpis: DashboardKpis }) {
  return (
    <div
      className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6"
      data-testid="kpi-grid"
    >
      <KpiCard label="Active Clients" value={String(kpis.activeClients)} />
      <KpiCard label="Today Pickups" value={String(kpis.todayPickups)} />
      <KpiCard label="Today Deliveries" value={String(kpis.todayDeliveries)} />
      <KpiCard
        label="Orders In Progress"
        value={String(kpis.ordersInProgress)}
      />
      <KpiCard
        label="Outstanding Dues"
        value={formatInr(kpis.outstandingDuesPaise)}
      />
      <KpiCard
        label="Missing Items This Month"
        value={String(kpis.missingItemsThisMonth)}
      />
    </div>
  );
}

/** The active Admin_Alert strip summarising blocked lots (Req 17.3). */
function AlertStrip({ alerts }: { alerts: DashboardAlert[] }) {
  return (
    <Card data-testid="alert-strip">
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>Alerts</CardTitle>
        <Badge variant={alerts.length > 0 ? 'destructive' : 'secondary'} data-testid="alert-count">
          {alerts.length}
        </Badge>
      </CardHeader>
      <CardContent>
        {alerts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No active alerts.</p>
        ) : (
          <ul className="space-y-2">
            {alerts.map((alert) => (
              <li
                key={alert.id}
                className="flex items-center gap-3 text-sm"
                aria-live="polite"
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full bg-destructive"
                  aria-hidden
                />
                <span className="flex-1 truncate">{alert.message}</span>
                <Badge variant="outline">{alert.status}</Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** A single scheduled pickup/delivery row in the current-day schedule (Req 17.2). */
function ScheduleRow({ entry }: { entry: ScheduleEntry }) {
  return (
    <li className="flex items-center gap-3 text-sm">
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: entry.color }}
        aria-hidden
      />
      <span className="flex-1 truncate">{entry.clientName}</span>
      <Badge variant={entry.kind === 'PICKUP' ? 'default' : 'secondary'}>
        {entry.kind}
      </Badge>
    </li>
  );
}

/** The current-day schedule card (Req 17.2). */
function TodaySchedule({ schedule }: { schedule: DayRoute }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Today's Schedule</CardTitle>
      </CardHeader>
      <CardContent>
        {schedule.isHoliday ? (
          <p className="text-sm text-muted-foreground">
            {schedule.date} is a holiday — no scheduled runs.
          </p>
        ) : schedule.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing scheduled for {schedule.date}.
          </p>
        ) : (
          <ul className="space-y-2">
            {schedule.entries.map((entry) => (
              <ScheduleRow
                key={`${entry.clientId}-${entry.kind}`}
                entry={entry}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Admin operational dashboard (Req 17). Renders the six KPI cards (17.1), the
 * current-day schedule (17.2), the active Admin_Alert strip (17.3), and the
 * Laundry Pulse live ticker (17.3, 17.4).
 *
 * Data comes from {@link useDashboard}, whose TanStack Query background
 * `refetchInterval` keeps the displayed values current as the underlying data
 * changes (Req 17.4) without any manual refresh.
 */
export function DashboardPage() {
  const { data, isLoading, isError, error, refetch } = useDashboard();

  if (isLoading) {
    return <p className="p-4 text-sm text-muted-foreground">Loading dashboard…</p>;
  }
  if (isError || !data) {
    return (
      <div className="space-y-3 p-4">
        <p className="text-sm text-destructive">
          Could not load the dashboard
          {error instanceof Error ? `: ${error.message}` : '.'}
        </p>
        <button
          type="button"
          className="text-sm font-medium text-primary underline"
          onClick={() => void refetch()}
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4 p-4" data-testid="dashboard">
      <KpiGrid kpis={data.kpis} />
      <AlertStrip alerts={data.alerts} />
      <div className="grid gap-4 lg:grid-cols-2">
        <TodaySchedule schedule={data.todaySchedule} />
        <Ticker activity={data.recentActivity} />
      </div>
    </div>
  );
}
