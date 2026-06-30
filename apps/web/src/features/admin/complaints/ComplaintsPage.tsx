import { useState } from 'react';
import { useForm } from 'react-hook-form';
import {
  ComplaintStatus,
  ComplaintType,
  createComplaintSchema,
  type Complaint,
  type ComplaintStatus as ComplaintStatusValue,
  type ComplaintType as ComplaintTypeValue,
} from '@bls/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  useChangeComplaintStatus,
  useComplaints,
  useCreateComplaint,
} from './use-complaints';

/** Map a complaint status to a Badge variant. */
function statusVariant(
  status: ComplaintStatusValue,
): 'default' | 'secondary' | 'destructive' {
  if (status === 'OPEN') return 'destructive';
  if (status === 'RESOLVED') return 'secondary';
  return 'default';
}

/** Inline form to log a new complaint on behalf of a client (Req 15.1). */
function LogComplaintForm() {
  const create = useCreateComplaint();
  const [formError, setFormError] = useState<string | null>(null);
  const { register, handleSubmit, reset } = useForm<{
    clientId: string;
    type: ComplaintTypeValue;
    detail: string;
  }>({ defaultValues: { clientId: '', type: 'MISSING_ITEM', detail: '' } });

  const onSubmit = handleSubmit((values) => {
    setFormError(null);
    // Validate with the shared schema on submit (mirrors LoginPage) so the rules
    // never drift from the API; omit an empty optional detail.
    const parsed = createComplaintSchema.safeParse({
      clientId: values.clientId,
      type: values.type,
      detail: values.detail ? values.detail : undefined,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Invalid complaint');
      return;
    }
    create.mutate(parsed.data, { onSuccess: () => reset() });
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Log a complaint</CardTitle>
      </CardHeader>
      <CardContent>
        <form className="space-y-3" onSubmit={onSubmit} aria-label="log complaint">
          <label className="block text-sm">
            Client id
            <input
              className="mt-1 w-full rounded-md border px-3 py-2 text-sm"
              placeholder="client uuid"
              data-testid="complaint-client-id"
              {...register('clientId')}
            />
          </label>
          <label className="block text-sm">
            Type
            <select
              className="mt-1 w-full rounded-md border px-3 py-2 text-sm"
              data-testid="complaint-type"
              {...register('type')}
            >
              {(ComplaintType.options as ComplaintTypeValue[]).map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            Detail
            <textarea
              className="mt-1 w-full rounded-md border px-3 py-2 text-sm"
              rows={2}
              data-testid="complaint-detail"
              {...register('detail')}
            />
          </label>
          <Button type="submit" data-testid="complaint-submit" disabled={create.isPending}>
            Log complaint
          </Button>
          {formError ? (
            <p className="text-sm text-destructive">{formError}</p>
          ) : null}
          {create.isError ? (
            <p className="text-sm text-destructive">
              Could not log complaint
              {create.error instanceof Error
                ? `: ${create.error.message}`
                : '.'}
            </p>
          ) : null}
        </form>
      </CardContent>
    </Card>
  );
}

/** A single complaint row with status-change actions (Req 15.2, 15.3). */
function ComplaintRow({ complaint }: { complaint: Complaint }) {
  const change = useChangeComplaintStatus();
  const statuses = ComplaintStatus.options as ComplaintStatusValue[];

  return (
    <Card data-testid="complaint-row" data-status={complaint.status}>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>
          {complaint.type} · Client {complaint.clientId.slice(0, 8)}
        </CardTitle>
        <Badge variant={statusVariant(complaint.status)}>
          {complaint.status}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-2">
        {complaint.detail ? (
          <p className="text-sm text-muted-foreground">{complaint.detail}</p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {statuses
            .filter((status) => status !== complaint.status)
            .map((status) => (
              <Button
                key={status}
                variant="secondary"
                disabled={change.isPending}
                data-testid={`complaint-status-${status}`}
                onClick={() => change.mutate({ id: complaint.id, status })}
              >
                Mark {status}
              </Button>
            ))}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Admin Complaints page (Req 15): logs complaints on behalf of clients and
 * tracks each to resolution through Open → In Progress → Resolved. Every status
 * change records the acting Admin + a UTC timestamp on the server.
 */
export function ComplaintsPage() {
  const { data, isLoading, isError, error, refetch } = useComplaints();
  const [showForm, setShowForm] = useState(false);

  return (
    <div className="space-y-4 p-4" data-testid="complaints-page">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Complaints
          <span className="ml-2 text-foreground">({data?.length ?? 0})</span>
        </h2>
        <Button variant="ghost" data-testid="complaints-toggle" onClick={() => setShowForm((value) => !value)}>
          {showForm ? 'Close' : 'Log complaint'}
        </Button>
      </div>

      {showForm ? <LogComplaintForm /> : null}

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading complaints…</p>
      ) : isError ? (
        <div className="space-y-3">
          <p className="text-sm text-destructive">
            Could not load complaints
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
      ) : (data ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">No complaints logged.</p>
      ) : (
        <div className="space-y-3">
          {(data ?? []).map((complaint) => (
            <ComplaintRow key={complaint.id} complaint={complaint} />
          ))}
        </div>
      )}
    </div>
  );
}
