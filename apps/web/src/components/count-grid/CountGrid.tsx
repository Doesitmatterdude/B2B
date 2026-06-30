import { useMemo } from 'react';
import {
  useWatch,
  type Control,
  type FieldErrors,
  type UseFormRegister,
} from 'react-hook-form';
import { cn } from '@/lib/cn';
import {
  countKey,
  gridGrandTotal,
  type BagOption,
  type CountColumn,
} from './grid';

/** The pickup form value shape the grid reads/writes. */
export interface PickupFormValues {
  counts: Record<string, number>;
}

export interface CountGridProps {
  columns: CountColumn[];
  /** Active bags for a Hostel/PG client; when empty a single standard batch is used. */
  bags?: BagOption[];
  register: UseFormRegister<PickupFormValues>;
  control: Control<PickupFormValues>;
  errors?: FieldErrors<PickupFormValues>;
}

/** One numeric count input for a (column, bag) cell (Req 8.1, 8.8). */
function CountInput({
  name,
  register,
  invalid,
}: {
  name: `counts.${string}`;
  register: UseFormRegister<PickupFormValues>;
  invalid: boolean;
}) {
  return (
    <input
      type="number"
      inputMode="numeric"
      min={0}
      max={9999}
      step={1}
      aria-invalid={invalid}
      data-testid={`count-input-${name.slice('counts.'.length)}`}
      className={cn(
        'h-11 w-24 rounded-md border bg-background px-3 text-right tabular-nums',
        invalid ? 'border-destructive' : 'border-input',
      )}
      {...register(name, { valueAsNumber: true, min: 0, max: 9999 })}
    />
  );
}

/**
 * Per-item pickup count grid (Req 8.1, 8.2, 8.7). Renders one numeric input per
 * configured Item_Column — and, when the client has Active bags, one input per
 * (column, bag) — and shows a grand total that recomputes live as any cell
 * changes (well within the 1s budget of Req 8.2, via `useWatch`).
 */
export function CountGrid({
  columns,
  bags = [],
  register,
  control,
  errors,
}: CountGridProps) {
  const counts = useWatch({ control, name: 'counts' }) ?? {};
  const grandTotal = useMemo(() => gridGrandTotal(counts), [counts]);
  const countErrors = errors?.counts as
    | Record<string, unknown>
    | undefined;

  const hasBags = bags.length > 0;

  return (
    <div className="space-y-3">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className="p-2 text-left font-medium">Item</th>
            {hasBags ? (
              bags.map((bag) => (
                <th key={bag.id} className="p-2 text-right font-medium">
                  {bag.label}
                </th>
              ))
            ) : (
              <th className="p-2 text-right font-medium">Count</th>
            )}
          </tr>
        </thead>
        <tbody>
          {columns.map((column) => (
            <tr key={column.itemTypeId} className="border-t border-border">
              <td className="p-2">{column.label}</td>
              {hasBags ? (
                bags.map((bag) => {
                  const key = countKey(column.itemTypeId, bag.id);
                  return (
                    <td key={bag.id} className="p-2 text-right">
                      <CountInput
                        name={`counts.${key}`}
                        register={register}
                        invalid={Boolean(countErrors?.[key])}
                      />
                    </td>
                  );
                })
              ) : (
                <td className="p-2 text-right">
                  <CountInput
                    name={`counts.${countKey(column.itemTypeId, null)}`}
                    register={register}
                    invalid={Boolean(countErrors?.[column.itemTypeId])}
                  />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      <div
        className="flex items-center justify-between rounded-md bg-secondary px-4 py-3"
        aria-label="grand total"
      >
        <span className="text-sm font-medium text-muted-foreground">
          Grand total
        </span>
        <span className="text-lg font-semibold tabular-nums" data-testid="grand-total">
          {grandTotal}
        </span>
      </div>
    </div>
  );
}
