import { useMemo, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { useMutation } from '@tanstack/react-query';
import {
  DISCREPANCY_KINDS,
  type Stage2Result,
  type TaggingLotView,
} from '@bls/shared';
import { Button } from '@/components/ui/button';
import { useIdempotencyKey } from '@/hooks/use-idempotency-key';
import {
  buildDiscrepancies,
  buildStage2Lines,
  defaultTaggingCounts,
  taggingCells,
  unclassifiedKeys,
  type ItemLabel,
  type TaggingFormValues,
} from './tagging';
import { defaultSubmitTagging, type SubmitTagging } from './tagging-submit';

export interface TaggingCountFlowProps {
  /** The lot's expected-vs-actual view (Stage 1 expected per item — Req 9.2). */
  lot: TaggingLotView;
  /** Labels for the lot's item types (for display). */
  itemLabels?: ItemLabel[];
  /** Injectable submit (defaults to the real POST) — eases testing. */
  onSubmitTagging?: SubmitTagging;
  /** Called with the tagged/blocked lot on a successful submission. */
  onSuccess?: (result: Stage2Result) => void;
}

/**
 * Stage 2 tagging capture flow (Req 9.*). Shows each item's Stage 1 expected
 * value beside an editable recount, and — for any cell whose recount differs —
 * REQUIRES a Missing/Extra/Unknown/Found classification before submit (Req 9.3),
 * mirroring the server rule with `@bls/shared`. On submit it posts the recount
 * with an `Idempotency-Key`; the lot advances to TAGGED when there is no
 * discrepancy, or is held (blocked) pending Admin acknowledgement otherwise.
 */
export function TaggingCountFlow({
  lot,
  itemLabels = [],
  onSubmitTagging = defaultSubmitTagging,
  onSuccess,
}: TaggingCountFlowProps) {
  const cells = useMemo(() => taggingCells(lot.items), [lot.items]);
  const labelOf = useMemo(() => {
    const map = new Map(itemLabels.map((l) => [l.itemTypeId, l.label]));
    return (itemTypeId: string) => map.get(itemTypeId) ?? itemTypeId;
  }, [itemLabels]);

  const { register, control, handleSubmit } = useForm<TaggingFormValues>({
    defaultValues: {
      counts: defaultTaggingCounts(cells),
      classifications: {},
    },
  });

  const [formError, setFormError] = useState<string | null>(null);
  const idempotency = useIdempotencyKey();

  // Live difference detection so classification selects appear inline (Req 9.2).
  const watchedCounts = useWatch({ control, name: 'counts' }) ?? {};

  const mutation = useMutation({
    mutationFn: onSubmitTagging,
    onSuccess: (result) => {
      idempotency.reset();
      onSuccess?.(result);
    },
  });

  const submit = handleSubmit((values) => {
    setFormError(null);

    // Req 9.3: every difference from the Stage 1 count must be classified.
    const unclassified = unclassifiedKeys(cells, values);
    if (unclassified.length > 0) {
      setFormError(
        'Classify every difference from the pickup count (Missing/Extra/Unknown/Found) before submitting.',
      );
      return;
    }

    mutation.mutate({
      lotId: lot.lotId,
      idempotencyKey: idempotency.key,
      baseVersion: lot.version,
      recordedAt: new Date().toISOString(),
      lines: buildStage2Lines(cells, values.counts),
      discrepancies: buildDiscrepancies(cells, values),
      defects: [],
    });
  });

  return (
    <form className="space-y-6 p-4" onSubmit={submit} aria-label="tagging count">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className="p-2 text-left font-medium">Item</th>
            <th className="p-2 text-right font-medium">Expected</th>
            <th className="p-2 text-right font-medium">Actual</th>
            <th className="p-2 text-left font-medium">Classification</th>
          </tr>
        </thead>
        <tbody>
          {cells.map((cell) => {
            const actual = Number(watchedCounts[cell.key] ?? cell.expected);
            const differs = actual !== cell.expected;
            return (
              <tr key={cell.key} className="border-t border-border">
                <td className="p-2">
                  {labelOf(cell.itemTypeId)}
                  {cell.bagId ? (
                    <span className="ml-1 text-xs text-muted-foreground">
                      (bag)
                    </span>
                  ) : null}
                </td>
                <td className="p-2 text-right tabular-nums text-muted-foreground">
                  {cell.expected}
                </td>
                <td className="p-2 text-right">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    step={1}
                    aria-label={`actual ${cell.key}`}
                    className="h-11 w-24 rounded-md border border-input bg-background px-3 text-right tabular-nums"
                    {...register(`counts.${cell.key}` as const, {
                      valueAsNumber: true,
                    })}
                  />
                </td>
                <td className="p-2">
                  {differs ? (
                    <select
                      aria-label={`classify ${cell.key}`}
                      className="h-11 rounded-md border border-input bg-background px-2"
                      defaultValue=""
                      {...register(`classifications.${cell.key}` as const)}
                    >
                      <option value="" disabled>
                        Classify…
                      </option>
                      {DISCREPANCY_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {kind}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {formError ? (
        <p className="text-sm text-destructive" role="alert">
          {formError}
        </p>
      ) : null}

      {mutation.isError ? (
        <p className="text-sm text-destructive" role="alert">
          Could not submit tagging count
          {mutation.error instanceof Error ? `: ${mutation.error.message}` : '.'}
        </p>
      ) : null}

      {mutation.isSuccess ? (
        <p
          className={
            mutation.data?.hasDiscrepancy
              ? 'text-sm text-amber-600'
              : 'text-sm text-emerald-600'
          }
          role="status"
        >
          {mutation.data?.hasDiscrepancy
            ? 'Tagging recorded — discrepancy raised; lot held for Admin acknowledgement.'
            : 'Tagging recorded — lot tagged.'}
        </p>
      ) : null}

      <Button type="submit" disabled={mutation.isPending} className="w-full" data-testid="tagging-submit">
        {mutation.isPending ? 'Submitting…' : 'Submit tagging'}
      </Button>
    </form>
  );
}
