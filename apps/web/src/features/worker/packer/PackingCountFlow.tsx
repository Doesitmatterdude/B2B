import { useMemo } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { useMutation } from '@tanstack/react-query';
import {
  type PackingReconciliationView,
  type Stage3Result,
} from '@bls/shared';
import { Button } from '@/components/ui/button';
import { useIdempotencyKey } from '@/hooks/use-idempotency-key';
import {
  buildStage3Lines,
  defaultPackingCounts,
  liveReconciliation,
  packingCells,
  type ItemLabel,
} from './packing';
import { defaultSubmitPacking, type SubmitPacking } from './packing-submit';

export interface PackingCountFlowProps {
  /** The lot's three-way reconciliation view (Stage 1/2/3 per item — Req 10.2). */
  lot: PackingReconciliationView;
  /** Labels for the lot's item types (for display). */
  itemLabels?: ItemLabel[];
  /** Injectable submit (defaults to the real POST) — eases testing. */
  onSubmitPacking?: SubmitPacking;
  /** Called with the packed/blocked lot on a successful submission. */
  onSuccess?: (result: Stage3Result) => void;
}

interface PackingFormValues {
  counts: Record<string, number>;
}

/**
 * Stage 3 packing capture flow (Req 10.*). Shows each item's Stage 1, Stage 2,
 * and (editable) Stage 3 counts side by side (Req 10.2), with a LIVE per-item
 * net shortfall + stage-interval attribution recomputed from the shared math
 * (Req 10.3, 10.4) and a running lot net shortfall versus the configured
 * threshold (Req 10.6). On submit it posts the packing count with an
 * `Idempotency-Key`; the lot advances to PACKED when there is no flagged
 * discrepancy, and an Investigation is auto-created server-side when the lot net
 * shortfall exceeds the threshold.
 */
export function PackingCountFlow({
  lot,
  itemLabels = [],
  onSubmitPacking = defaultSubmitPacking,
  onSuccess,
}: PackingCountFlowProps) {
  const cells = useMemo(() => packingCells(lot.items), [lot.items]);
  const labelOf = useMemo(() => {
    const map = new Map(itemLabels.map((l) => [l.itemTypeId, l.label]));
    return (itemTypeId: string) => map.get(itemTypeId) ?? itemTypeId;
  }, [itemLabels]);

  const { register, control, handleSubmit } = useForm<PackingFormValues>({
    defaultValues: { counts: defaultPackingCounts(cells) },
  });

  const idempotency = useIdempotencyKey();
  const watchedCounts = useWatch({ control, name: 'counts' }) ?? {};
  const { rows, lotNetShortfall } = liveReconciliation(cells, watchedCounts);
  const exceeds = lotNetShortfall > lot.shortfallThreshold;

  const mutation = useMutation({
    mutationFn: onSubmitPacking,
    onSuccess: (result) => {
      idempotency.reset();
      onSuccess?.(result);
    },
  });

  const submit = handleSubmit((values) => {
    mutation.mutate({
      lotId: lot.lotId,
      idempotencyKey: idempotency.key,
      baseVersion: lot.version,
      recordedAt: new Date().toISOString(),
      lines: buildStage3Lines(cells, values.counts),
      discrepancies: [],
      defects: [],
    });
  });

  return (
    <form className="space-y-6 p-4" onSubmit={submit} aria-label="packing count">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className="p-2 text-left font-medium">Item</th>
            <th className="p-2 text-right font-medium">S1</th>
            <th className="p-2 text-right font-medium">S2</th>
            <th className="p-2 text-right font-medium">S3</th>
            <th className="p-2 text-right font-medium">Shortfall</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-border">
              <td className="p-2">
                {labelOf(row.itemTypeId)}
                {row.bagId ? (
                  <span className="ml-1 text-xs text-muted-foreground">(bag)</span>
                ) : null}
              </td>
              <td className="p-2 text-right tabular-nums text-muted-foreground">
                {row.stage1}
              </td>
              <td className="p-2 text-right tabular-nums text-muted-foreground">
                {row.stage2}
              </td>
              <td className="p-2 text-right">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  aria-label={`stage3 ${row.key}`}
                  className="h-11 w-24 rounded-md border border-input bg-background px-3 text-right tabular-nums"
                  {...register(`counts.${row.key}` as const, {
                    valueAsNumber: true,
                  })}
                />
              </td>
              <td
                className={
                  row.netShortfall > 0
                    ? 'p-2 text-right tabular-nums text-amber-600'
                    : 'p-2 text-right tabular-nums text-muted-foreground'
                }
              >
                {row.netShortfall}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div
        className={
          exceeds
            ? 'rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700'
            : 'rounded-md border border-border p-3 text-sm text-muted-foreground'
        }
        role="status"
        data-testid="reconciliation"
      >
        Lot net shortfall: <span className="font-semibold">{lotNetShortfall}</span>{' '}
        (threshold {lot.shortfallThreshold})
        {exceeds
          ? ' — exceeds threshold; an investigation will be opened on submit.'
          : null}
      </div>

      {mutation.isError ? (
        <p className="text-sm text-destructive" role="alert">
          Could not submit packing count
          {mutation.error instanceof Error ? `: ${mutation.error.message}` : '.'}
        </p>
      ) : null}

      {mutation.isSuccess ? (
        <p
          className={
            mutation.data?.investigationCreated
              ? 'text-sm text-amber-600'
              : 'text-sm text-emerald-600'
          }
          role="status"
        >
          {mutation.data?.investigationCreated
            ? 'Packing recorded — net shortfall over threshold; investigation opened.'
            : 'Packing recorded — lot packed.'}
        </p>
      ) : null}

      <Button type="submit" disabled={mutation.isPending} className="w-full" data-testid="packing-submit">
        {mutation.isPending ? 'Submitting…' : 'Submit packing'}
      </Button>
    </form>
  );
}
