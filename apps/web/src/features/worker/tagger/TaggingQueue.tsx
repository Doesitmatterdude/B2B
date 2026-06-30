import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { TaggingCountFlow } from './TaggingCountFlow';
import { useTaggingLot, useTaggingQueue } from './use-tagging-queue';

/** Renders the recount flow for a selected lot, fetching its expected view. */
function SelectedLot({ lotId, onDone }: { lotId: string; onDone: () => void }) {
  const { data, isLoading, isError, error } = useTaggingLot(lotId);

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
      <TaggingCountFlow lot={data} onSuccess={onDone} />
    </div>
  );
}

/**
 * Tagger incoming queue (Req 9.1): lists lots with status COLLECTED awaiting a
 * Stage 2 recount, ordered by earliest pickup. Selecting a lot opens the
 * {@link TaggingCountFlow}. Lots already blocked by a discrepancy are flagged.
 */
export function TaggingQueue() {
  const { data, isLoading, isError, error, refetch } = useTaggingQueue();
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
    return <p className="p-4 text-sm text-muted-foreground">Loading tagging queue…</p>;
  }
  if (isError) {
    return (
      <div className="space-y-3 p-4">
        <p className="text-sm text-destructive">
          Could not load the tagging queue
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
    <div className="space-y-4 p-4" data-testid="tagging-queue">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Tagging queue
        <span className="ml-2 text-foreground">({lots.length})</span>
      </h2>
      {lots.length === 0 ? (
        <p className="text-sm text-muted-foreground">No lots awaiting tagging.</p>
      ) : (
        <div className="space-y-3">
          {lots.map((lot) => (
            <Card key={lot.lotId} data-testid="tagging-lot">
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle>Lot {lot.lotId.slice(0, 8)}</CardTitle>
                {lot.blocked ? (
                  <Badge variant="destructive">Blocked</Badge>
                ) : (
                  <Badge variant="secondary">{lot.itemCount} items</Badge>
                )}
              </CardHeader>
              <CardContent>
                <Button
                  className="w-full"
                  data-testid="open-tagging"
                  onClick={() => setSelectedLotId(lot.lotId)}
                >
                  Open tagging count
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
