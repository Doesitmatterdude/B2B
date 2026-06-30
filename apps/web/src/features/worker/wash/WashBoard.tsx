import type { LotBoardCard, LotStatus } from '@bls/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  WASH_COLUMNS,
  nextWashStatus,
  useTransitionLot,
  useWashColumn,
} from './use-wash-board';

/** Human label for each wash-pipeline column. */
const COLUMN_LABEL: Record<string, string> = {
  WASHED: 'Washed',
  DRYING: 'Drying',
  IRONED: 'Ironed',
};

function LotCard({
  lot,
  onAdvance,
  advancing,
}: {
  lot: LotBoardCard;
  onAdvance: (lot: LotBoardCard, target: LotStatus) => void;
  advancing: boolean;
}) {
  const next = nextWashStatus(lot.status);
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>Lot {lot.lotId.slice(0, 8)}</CardTitle>
        {lot.blocked ? <Badge variant="destructive">Blocked</Badge> : null}
      </CardHeader>
      <CardContent>
        {next ? (
          <Button
            className="w-full"
            disabled={advancing || lot.blocked}
            onClick={() => onAdvance(lot, next)}
          >
            {`Move to ${COLUMN_LABEL[next] ?? next}`}
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">Ready for packing</p>
        )}
      </CardContent>
    </Card>
  );
}

function WashColumn({
  status,
  onAdvance,
  advancing,
}: {
  status: LotStatus;
  onAdvance: (lot: LotBoardCard, target: LotStatus) => void;
  advancing: boolean;
}) {
  const { data, isLoading, isError } = useWashColumn(status);
  const lots = data ?? [];
  return (
    <div className="flex-1 space-y-3">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {COLUMN_LABEL[status] ?? status}
        <span className="ml-2 text-foreground">({lots.length})</span>
      </h3>
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : isError ? (
        <p className="text-sm text-destructive">Could not load column.</p>
      ) : lots.length === 0 ? (
        <p className="text-sm text-muted-foreground">No lots.</p>
      ) : (
        lots.map((lot) => (
          <LotCard
            key={lot.lotId}
            lot={lot}
            onAdvance={onAdvance}
            advancing={advancing}
          />
        ))
      )}
    </div>
  );
}

/**
 * Wash-pipeline Kanban board (Req 13.1): three columns — Washed → Drying →
 * Ironed — with a one-tap advance to the next forward status. Advancement is
 * forward-by-one and rejected by the server for blocked lots (Req 12.3, 13.2),
 * which the card disables proactively.
 */
export function WashBoard() {
  const transition = useTransitionLot();
  const onAdvance = (lot: LotBoardCard, target: LotStatus) =>
    transition.mutate({
      lotId: lot.lotId,
      targetStatus: target,
      baseVersion: lot.version,
    });

  return (
    <div className="space-y-4 p-4">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Wash pipeline
      </h2>
      {transition.isError ? (
        <p className="text-sm text-destructive" role="alert">
          Could not move lot
          {transition.error instanceof Error
            ? `: ${transition.error.message}`
            : '.'}
        </p>
      ) : null}
      <div className="flex flex-col gap-6 md:flex-row">
        {WASH_COLUMNS.map((status) => (
          <WashColumn
            key={status}
            status={status}
            onAdvance={onAdvance}
            advancing={transition.isPending}
          />
        ))}
      </div>
    </div>
  );
}
