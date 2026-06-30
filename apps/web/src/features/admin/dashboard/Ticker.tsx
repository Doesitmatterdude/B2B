import { formatInKolkata, type PulseActivity } from '@bls/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/cn';

/** Map an activity kind to an accent color for at-a-glance scanning. */
function kindAccent(kind: PulseActivity['kind']): string {
  switch (kind) {
    case 'DISCREPANCY':
      return 'bg-destructive';
    case 'LOT_STATUS':
      return 'bg-primary';
    case 'COUNT':
    default:
      return 'bg-secondary-foreground/60';
  }
}

/**
 * Laundry Pulse live activity ticker (Req 17.3, 17.4). Renders the most recent
 * operational events — lot status transitions, discrepancies, and count entries
 * — newest first. The feed is supplied by the auto-refreshing dashboard query,
 * so it updates live without a manual refresh.
 */
export function Ticker({ activity }: { activity: PulseActivity[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Laundry Pulse</CardTitle>
      </CardHeader>
      <CardContent>
        {activity.length === 0 ? (
          <p className="text-sm text-muted-foreground">No recent activity.</p>
        ) : (
          <ul className="space-y-2" aria-live="polite">
            {activity.map((item) => (
              <li key={item.id} className="flex items-center gap-3 text-sm">
                <span
                  className={cn(
                    'h-2 w-2 shrink-0 rounded-full',
                    kindAccent(item.kind),
                  )}
                  aria-hidden
                />
                <span className="flex-1 truncate">{item.message}</span>
                <time
                  className="shrink-0 text-xs text-muted-foreground"
                  dateTime={item.at}
                >
                  {formatInKolkata(item.at, {
                    hour: '2-digit',
                    minute: '2-digit',
                    day: undefined,
                    month: undefined,
                    year: undefined,
                  })}
                </time>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
