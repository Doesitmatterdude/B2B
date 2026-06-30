import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PackingCountFlow } from './PackingCountFlow';
import { usePackerQueue, usePackingLot } from './use-packer-queue';

/** Renders the packing flow for a selected lot, fetching its reconciliation view. */
function SelectedLot({ lotId, onDone }: { lotId: string; onDone: () => void }) {
  const { data, isLoading, isError, error } = usePackingLot(lotId);

  if (isLoading) {
    return <p className="p-4 text-sm text-muted-foreground">Loading lot…</p>;
  }
  if (isError || !data) {
    return (
      <p className="p-4 text-sm text-destructive">
        Could not load lot{error instanceof Error ? `: ${error.message}` : '.'}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <Button variant="ghost" onClick={onDone}>
        ← Back to queue
      </Button>
      <PackingCountFlow lot={data} onSuccess={onDone} />
    </div>
  );
}

/**
 * Packer queue (Req 10.1): lists lots with status IRONED awaiting a Stage 3
 * packing count, Hotel-client lots first then all others, each group by earliest
 * pickup. Selecting a lot opens the {@link PackingCountFlow}. Lots already
 * blocked by a discrepancy are flagged.
 */
export function PackerQueue() {
  const { data, isLoading, isError, error, refetch } = usePackerQueue();
  const [selectedLotId, setSelectedLotId] = useState<string | null>(null);

  if (selectedLotId) {
    return (
      <SelectedLot
        lotId={selectedLotId}
        onDone={() => {
          setSelectedLotId(null);
          void refetch();
        }}
      />
    );
  }

  if (isLoading) {
    return <p className="p-4 text-sm text-muted-foreground">Loading packing queue…</p>;
  }
  if (isError) {
    return (
      <div className="space-y-3 p-4">
        <p className="text-sm text-destructive">
          Could not load the packing queue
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

  const lots = data ?? [];
  return (
    <div className="space-y-4 p-4" data-testid="packing-queue">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Packing queue
        <span className="ml-2 text-foreground">({lots.length})</span>
      </h2>
      {lots.length === 0 ? (
        <p className="text-sm text-muted-foreground">No lots awaiting packing.</p>
      ) : (
        <div className="space-y-3">
          {lots.map((lot) => (
            <Card key={lot.lotId} data-testid="packing-lot">
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle>Lot {lot.lotId.slice(0, 8)}</CardTitle>
                <div className="flex items-center gap-2">
                  {lot.clientType === 'HOTEL' ? (
                    <Badge>Hotel</Badge>
                  ) : null}
                  {lot.blocked ? (
                    <Badge variant="destructive">Blocked</Badge>
                  ) : (
                    <Badge variant="secondary">{lot.itemCount} items</Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                <Button
                  className="w-full"
                  data-testid="open-packing"
                  onClick={() => setSelectedLotId(lot.lotId)}
                >
                  Open packing count
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
