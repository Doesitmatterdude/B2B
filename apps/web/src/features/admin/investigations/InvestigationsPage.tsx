import { useState } from 'react';
import {
  nextInvestigationStatuses,
  type Investigation,
  type InvestigationStatusValue,
} from '@bls/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  useChangeInvestigationStatus,
  useInvestigations,
} from './use-investigations';

/** Map a status to a Badge variant for at-a-glance triage. */
function statusVariant(
  status: InvestigationStatusValue,
): 'default' | 'secondary' | 'destructive' {
  if (status === 'OPEN' || status === 'INVESTIGATING') return 'destructive';
  if (status === 'CLOSED') return 'secondary';
  return 'default';
}

/** A single investigation row with its legal next-status actions (Req 14.4). */
function InvestigationRow({ investigation }: { investigation: Investigation }) {
  const change = useChangeInvestigationStatus();
  const nextStatuses = nextInvestigationStatuses(investigation.status);

  return (
    <Card data-testid="investigation-row" data-status={investigation.status}>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>
          Lot {investigation.lotId.slice(0, 8)} · {investigation.shortfallQty}{' '}
          short
        </CardTitle>
        <Badge variant={statusVariant(investigation.status)}>
          {investigation.status}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-sm text-muted-foreground">
          Client {investigation.clientId.slice(0, 8)} · origin{' '}
          {investigation.originStage}
        </p>
        {nextStatuses.length === 0 ? (
          <p className="text-sm text-muted-foreground">No further transitions.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {nextStatuses.map((next) => (
              <Button
                key={next}
                variant="secondary"
                disabled={change.isPending}
                data-testid={`investigation-transition-${next}`}
                onClick={() =>
                  change.mutate({ id: investigation.id, toStatus: next })
                }
              >
                Move to {next}
              </Button>
            ))}
          </div>
        )}
        {change.isError ? (
          <p className="text-sm text-destructive">
            Could not change status
            {change.error instanceof Error ? `: ${change.error.message}` : '.'}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * Admin Investigations page (Req 14): lists shortfall investigation cases —
 * both manually opened and auto-created on a threshold shortfall — and lets the
 * Admin advance each case along its legal lifecycle (Open → Investigating →
 * Recovered/Compensation → Closed). Illegal transitions are prevented in the UI
 * (only legal next statuses are offered) and enforced again by the server.
 */
export function InvestigationsPage() {
  const { data, isLoading, isError, error, refetch } = useInvestigations();
  const [filterOpen, setFilterOpen] = useState(false);

  if (isLoading) {
    return (
      <p className="p-4 text-sm text-muted-foreground">Loading investigations…</p>
    );
  }
  if (isError) {
    return (
      <div className="space-y-3 p-4">
        <p className="text-sm text-destructive">
          Could not load investigations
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

  const all = data ?? [];
  const cases = filterOpen
    ? all.filter((c) => c.status !== 'CLOSED')
    : all;

  return (
    <div className="space-y-4 p-4" data-testid="investigations-page">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Investigations
          <span className="ml-2 text-foreground">({cases.length})</span>
        </h2>
        <Button
          variant="ghost"
          data-testid="investigations-filter"
          onClick={() => setFilterOpen((value) => !value)}
        >
          {filterOpen ? 'Show all' : 'Hide closed'}
        </Button>
      </div>
      {cases.length === 0 ? (
        <p className="text-sm text-muted-foreground">No investigation cases.</p>
      ) : (
        <div className="space-y-3" data-testid="investigations-list">
          {cases.map((investigation) => (
            <InvestigationRow
              key={investigation.id}
              investigation={investigation}
            />
          ))}
        </div>
      )}
    </div>
  );
}
