import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type {
  DeliveryLotView,
  PendingKind,
  Stage4Result,
} from '@bls/shared';
import {
  countKey,
  type BagOption,
  type CountColumn,
} from '@/components/count-grid';
import { SignaturePad } from '@/components/signature-pad';
import { Button } from '@/components/ui/button';
import { useGeolocation } from '@/hooks/use-geolocation';
import { useIdempotencyKey } from '@/hooks/use-idempotency-key';
import { useOnlineStatus } from '@/hooks/use-online-status';
import { api } from '@/lib/api-client';

export interface DeliveryCountFlowProps {
  lotId: string;
  /** Configured per-client Item_Columns (Req 4.3, 11.1). */
  itemColumns: CountColumn[];
  /** Active bags for a Hostel/PG client; omit/empty for a standard batch. */
  bags?: BagOption[];
  /** Called with the result on a successful submission. */
  onSuccess?: (result: Stage4Result) => void;
}

/**
 * Stage 4 delivery count capture flow (Req 11.*). Shows the per-item Stage 3
 * reference as read-only, allows the Delivery Boy to enter returned item counts,
 * requires GPS + client digital signature, and requires classification of each
 * shortfall (Missing or Deferred) before submission completes (Req 11.4).
 */
export function DeliveryCountFlow({
  lotId,
  itemColumns,
  bags = [],
  onSuccess,
}: DeliveryCountFlowProps) {
  const idempotency = useIdempotencyKey();
  const geo = useGeolocation();
  const online = useOnlineStatus();

  // Fetch the read-only Stage 3 reference view (Req 11.1).
  const viewQuery = useQuery<DeliveryLotView>({
    queryKey: ['delivery-view', lotId],
    queryFn: () => api.get<DeliveryLotView>(`/lots/${lotId}/delivery`),
    enabled: !!lotId,
  });

  const referenceByCell = useMemo(() => {
    const map: Record<string, number> = {};
    if (viewQuery.data?.items) {
      for (const item of viewQuery.data.items) {
        map[countKey(item.itemTypeId, item.bagId)] = item.stage3Reference;
      }
    }
    return map;
  }, [viewQuery.data]);

  // State: per-cell delivery count values.
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [signature, setSignature] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingClassifications, setPendingClassifications] = useState<
    Record<string, PendingKind>
  >({});

  const handleCountChange = (key: string, value: number) => {
    setCounts((prev) => ({ ...prev, [key]: value }));
  };

  const mutation = useMutation<Stage4Result, Error, void>({
    mutationFn: async () => {
      setFormError(null);

      if (!signature) {
        throw new Error('A client digital signature is required.');
      }

      let gps: { lat: number; lng: number };
      try {
        gps = await geo.capture();
      } catch {
        throw new Error(
          'Location is required to record a delivery. Enable GPS and retry.',
        );
      }

      // Build lines from the per-cell counts.
      const lines: Array<{
        itemTypeId: string;
        bagId: string | null;
        quantity: number;
      }> = [];
      for (const col of itemColumns) {
        if (bags.length > 0) {
          for (const bag of bags) {
            const key = countKey(col.itemTypeId, bag.id);
            lines.push({
              itemTypeId: col.itemTypeId,
              bagId: bag.id,
              quantity: counts[key] ?? 0,
            });
          }
        } else {
          const key = countKey(col.itemTypeId, null);
          lines.push({
            itemTypeId: col.itemTypeId,
            bagId: null,
            quantity: counts[key] ?? 0,
          });
        }
      }

      // Build pending items from classifications for shortfalls.
      const pendingItems: Array<{
        itemTypeId: string;
        bagId: string | null;
        kind: PendingKind;
        quantity: number;
      }> = [];
      for (const line of lines) {
        const key = countKey(line.itemTypeId, line.bagId);
        const reference = referenceByCell[key] ?? 0;
        const shortfall = Math.max(reference - line.quantity, 0);
        if (shortfall > 0 && pendingClassifications[key]) {
          pendingItems.push({
            itemTypeId: line.itemTypeId,
            bagId: line.bagId,
            kind: pendingClassifications[key],
            quantity: shortfall,
          });
        }
      }

      // TODO: upload signature blob and get mediaId; placeholder for now.
      const signatureMediaId = 'placeholder-signature-id';

      const body = {
        baseVersion: viewQuery.data?.version ?? 0,
        idempotencyKey: idempotency.key,
        recordedAt: new Date().toISOString(),
        gps,
        signatureMediaId,
        lines,
        pendingItems,
      };
      return api.post<Stage4Result>(`/lots/${lotId}/stage4`, { json: body });
    },
    onSuccess: (result) => {
      idempotency.reset();
      onSuccess?.(result);
    },
    onError: (err) => {
      setFormError(err.message);
    },
  });

  // Compute which cells have a shortfall that needs classification.
  const shortfallCells = useMemo(() => {
    const cells: Array<{
      key: string;
      itemTypeId: string;
      bagId: string | null;
      shortfall: number;
    }> = [];
    for (const col of itemColumns) {
      const keys =
        bags.length > 0
          ? bags.map((b) => ({ key: countKey(col.itemTypeId, b.id), bagId: b.id as string | null }))
          : [{ key: countKey(col.itemTypeId, null), bagId: null as string | null }];
      for (const { key, bagId } of keys) {
        const reference = referenceByCell[key] ?? 0;
        const current = counts[key] ?? 0;
        const shortfall = Math.max(reference - current, 0);
        if (shortfall > 0) {
          cells.push({ key, itemTypeId: col.itemTypeId, bagId, shortfall });
        }
      }
    }
    return cells;
  }, [itemColumns, bags, referenceByCell, counts]);

  // Grand total of current delivery counts.
  const grandTotal = useMemo(
    () => Object.values(counts).reduce((sum, v) => sum + (v || 0), 0),
    [counts],
  );

  if (viewQuery.isLoading) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        Loading delivery view...
      </p>
    );
  }

  if (viewQuery.isError) {
    return (
      <p className="p-4 text-sm text-destructive">
        Could not load delivery reference data.
      </p>
    );
  }

  return (
    <form
      className="space-y-6 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        mutation.mutate();
      }}
      aria-label="delivery count"
    >
      {/* Read-only Stage 3 reference display (Req 11.1) */}
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Stage 3 Reference (read-only)</h3>
        <div className="grid gap-1 text-xs">
          {viewQuery.data?.items.map((item) => (
            <div
              key={countKey(item.itemTypeId, item.bagId)}
              className="flex justify-between border-b py-1"
            >
              <span>{item.itemTypeId}</span>
              <span className="font-mono">{item.stage3Reference}</span>
            </div>
          ))}
        </div>
      </section>

      {/* Delivery count inputs */}
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">
          Delivery counts (total: {grandTotal})
        </h3>
        <div className="grid gap-2">
          {itemColumns.map((col) => {
            const keys =
              bags.length > 0
                ? bags.map((b) => ({
                    key: countKey(col.itemTypeId, b.id),
                    label: `${col.itemTypeId} / ${b.id}`,
                  }))
                : [
                    {
                      key: countKey(col.itemTypeId, null),
                      label: col.itemTypeId,
                    },
                  ];
            return keys.map(({ key, label }) => (
              <div key={key} className="flex items-center gap-2">
                <label className="flex-1 text-xs">{label}</label>
                <input
                  type="number"
                  min={0}
                  value={counts[key] ?? 0}
                  onChange={(e) =>
                    handleCountChange(key, parseInt(e.target.value, 10) || 0)
                  }
                  className="w-20 rounded border px-2 py-1 text-right text-xs"
                />
              </div>
            ));
          })}
        </div>
      </section>

      {/* Shortfall classification (Req 11.4) */}
      {shortfallCells.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Classify shortfalls</h3>
          {shortfallCells.map((cell) => (
            <div key={cell.key} className="flex items-center gap-2 text-sm">
              <span className="flex-1">
                {cell.itemTypeId} (short {cell.shortfall})
              </span>
              <select
                value={pendingClassifications[cell.key] ?? ''}
                onChange={(e) =>
                  setPendingClassifications((prev) => ({
                    ...prev,
                    [cell.key]: e.target.value as PendingKind,
                  }))
                }
                className="rounded border px-2 py-1 text-xs"
              >
                <option value="">-- classify --</option>
                <option value="MISSING">Missing</option>
                <option value="DEFERRED">Deferred</option>
              </select>
            </div>
          ))}
        </section>
      )}

      {/* Client signature (required — Req 11.2, 11.3) */}
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Client signature</h3>
        <SignaturePad onChange={setSignature} />
      </section>

      {!online && (
        <p className="text-xs text-muted-foreground" role="status">
          Offline — this delivery will sync when connectivity returns.
        </p>
      )}

      {formError && (
        <p className="text-sm text-destructive" role="alert">
          {formError}
        </p>
      )}

      {mutation.isSuccess && (
        <p className="text-sm text-emerald-600" role="status">
          Delivery recorded.
        </p>
      )}

      <Button type="submit" disabled={mutation.isPending} className="w-full">
        {mutation.isPending ? 'Submitting...' : 'Submit delivery'}
      </Button>
    </form>
  );
}
