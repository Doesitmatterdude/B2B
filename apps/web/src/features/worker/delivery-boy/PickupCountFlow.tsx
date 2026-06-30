import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useMutation } from '@tanstack/react-query';
import type { Stage1Result } from '@bls/shared';
import {
  CountGrid,
  buildPickupLines,
  countKey,
  invalidCountKeys,
  type BagOption,
  type CountColumn,
  type PickupFormValues,
} from '@/components/count-grid';
import { PhotoCapture, type CapturedPhoto } from '@/components/photo-capture';
import { SignaturePad } from '@/components/signature-pad';
import { Button } from '@/components/ui/button';
import { useGeolocation } from '@/hooks/use-geolocation';
import { useIdempotencyKey } from '@/hooks/use-idempotency-key';
import { useOnlineStatus } from '@/hooks/use-online-status';
import { defaultSubmitPickup, type SubmitPickup } from './pickup-submit';

export interface PickupCountFlowProps {
  clientId: string;
  /** Configured per-client Item_Columns (Req 4.3, 8.1). */
  itemColumns: CountColumn[];
  /** Active bags for a Hostel/PG client; omit/empty for a standard batch (Req 8.7). */
  bags?: BagOption[];
  /** Injectable submit (defaults to the real upload + POST) — eases testing. */
  onSubmitPickup?: SubmitPickup;
  /** Called with the created/replayed lot on a successful submission. */
  onSuccess?: (result: Stage1Result) => void;
}

/** Build the default `counts` map with every (column, bag) cell initialised to 0. */
function defaultCounts(
  columns: CountColumn[],
  bags: BagOption[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const column of columns) {
    if (bags.length > 0) {
      for (const bag of bags) counts[countKey(column.itemTypeId, bag.id)] = 0;
    } else {
      counts[countKey(column.itemTypeId, null)] = 0;
    }
  }
  return counts;
}

/**
 * Stage 1 pickup capture flow (Req 8.*). Assembles the count grid (live grand
 * total — 8.2/8.7), the client signature pad (required — 8.4), and the optional
 * pickup photo (8.6) into a React Hook Form wired with the shared `@bls/shared`
 * validation. On submit it captures GPS (8.3), uploads the signature/photo, and
 * posts the count with an `Idempotency-Key` (8.9) via the api-client.
 */
export function PickupCountFlow({
  clientId,
  itemColumns,
  bags = [],
  onSubmitPickup = defaultSubmitPickup,
  onSuccess,
}: PickupCountFlowProps) {
  const counts = useMemo(
    () => defaultCounts(itemColumns, bags),
    [itemColumns, bags],
  );
  const { register, control, handleSubmit, getValues, reset, setError } =
    useForm<PickupFormValues>({ defaultValues: { counts } });

  const [signature, setSignature] = useState<string | null>(null);
  const [photo, setPhoto] = useState<CapturedPhoto | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const idempotency = useIdempotencyKey();
  const geo = useGeolocation();
  const online = useOnlineStatus();

  const mutation = useMutation({
    mutationFn: onSubmitPickup,
    onSuccess: (result) => {
      idempotency.reset();
      reset({ counts });
      setSignature(null);
      setPhoto(null);
      onSuccess?.(result);
    },
  });

  const submit = handleSubmit(async (values) => {
    setFormError(null);

    // Mirror the server per-item range rule (Req 8.8) with field-level errors,
    // retaining all entered values.
    const invalid = invalidCountKeys(values.counts);
    if (invalid.length > 0) {
      for (const key of invalid) {
        setError(`counts.${key}` as `counts.${string}`, {
          type: 'range',
          message: 'Enter an integer between 0 and 9,999',
        });
      }
      setFormError('Some counts are out of the allowed range (0–9,999).');
      return;
    }

    // Req 8.4: a client digital signature is required before submitting.
    if (!signature) {
      setFormError('A client digital signature is required.');
      return;
    }

    let gps;
    try {
      gps = await geo.capture();
    } catch {
      setFormError('Location is required to record a pickup. Enable GPS and retry.');
      return;
    }

    mutation.mutate({
      clientId,
      idempotencyKey: idempotency.key,
      recordedAt: new Date().toISOString(),
      gps,
      signatureDataUrl: signature,
      photo,
      lines: buildPickupLines(itemColumns, bags, getValues('counts')),
    });
  });

  return (
    <form className="space-y-6 p-4" onSubmit={submit} aria-label="pickup count">
      <CountGrid columns={itemColumns} bags={bags} register={register} control={control} />

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Client signature</h3>
        <SignaturePad onChange={setSignature} />
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Pickup photo (optional)</h3>
        <PhotoCapture onChange={setPhoto} />
      </section>

      {!online ? (
        <p className="text-xs text-muted-foreground" role="status">
          Offline — this pickup will sync when connectivity returns.
        </p>
      ) : null}

      {formError ? (
        <p className="text-sm text-destructive" role="alert">
          {formError}
        </p>
      ) : null}

      {mutation.isError ? (
        <p className="text-sm text-destructive" role="alert">
          Could not submit pickup
          {mutation.error instanceof Error ? `: ${mutation.error.message}` : '.'}
        </p>
      ) : null}

      {mutation.isSuccess ? (
        <p className="text-sm text-emerald-600" role="status">
          Pickup recorded — lot collected.
        </p>
      ) : null}

      <Button type="submit" disabled={mutation.isPending} className="w-full" data-testid="pickup-submit">
        {mutation.isPending ? 'Submitting…' : 'Submit pickup'}
      </Button>
    </form>
  );
}
