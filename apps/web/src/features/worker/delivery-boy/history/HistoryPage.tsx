import { formatInKolkata } from '@bls/shared';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { SyncIndicator } from '@/components/sync-indicator/SyncIndicator';
import {
  pickupStatusBadge,
  type PickupHistoryEntry,
} from './history';
import { usePickupHistory } from './use-pickup-history';

/** A single pickup history row. */
function HistoryRow({ entry }: { entry: PickupHistoryEntry }) {
  const badge = pickupStatusBadge(entry.status);
  return (
    <Card data-testid="history-row">
      <CardContent className="flex items-start justify-between gap-3 p-4">
        <div className="min-w-0 space-y-1">
          <p className="truncate text-sm font-semibold text-foreground">
            {entry.clientName ?? entry.clientId}
          </p>
          {/* Recorded timestamp rendered in Asia/Kolkata from the stored UTC. */}
          <p className="text-xs text-muted-foreground">
            {formatInKolkata(entry.recordedAt)}
          </p>
          {entry.detail ? (
            <p className="text-xs text-destructive">{entry.detail}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="text-sm font-semibold tabular-nums text-foreground">
            {entry.grandTotal}
          </span>
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
            total
          </span>
          <Badge variant={badge.variant} aria-label={`Sync status: ${badge.label}`}>
            {badge.label}
          </Badge>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Delivery-boy pickup history (Req 8.5, 16.6). Lists past Stage 1 pickups by
 * merging server-persisted lots with locally-queued offline submissions, each
 * row showing the client, the recorded timestamp (Asia/Kolkata), the grand
 * total, and the sync status (synced / pending / conflict / failed). The header
 * carries the shared sync indicator so connectivity/queue state is always
 * visible.
 */
export function HistoryPage() {
  const { entries, isLoading, isError, error, refetch } = usePickupHistory();

  return (
    <div className="space-y-4 p-4" data-testid="history-page">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Pickup History
          <span className="ml-2 text-foreground">({entries.length})</span>
        </h2>
        <SyncIndicator />
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading pickup history…</p>
      ) : isError ? (
        <div className="space-y-3">
          <p className="text-sm text-destructive">
            Could not load pickup history
            {error instanceof Error ? `: ${error.message}` : '.'}
          </p>
          <button
            type="button"
            className="text-sm font-medium text-primary underline"
            onClick={() => refetch()}
          >
            Retry
          </button>
        </div>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No pickups recorded yet.
        </p>
      ) : (
        <div className="space-y-3">
          {entries.map((entry) => (
            <HistoryRow key={entry.key} entry={entry} />
          ))}
        </div>
      )}
    </div>
  );
}
