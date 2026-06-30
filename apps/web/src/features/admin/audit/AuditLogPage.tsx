import { useState } from 'react';
import {
  AuditAction,
  formatInKolkata,
  type AuditAction as AuditActionValue,
  type AuditLogEntry,
} from '@bls/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuditLog } from './use-audit';

const PAGE_SIZE = 50;

/** Map an audit action to a Badge variant. */
function actionVariant(
  action: AuditActionValue,
): 'default' | 'secondary' | 'destructive' {
  if (action === 'PERMISSION_DENIED') return 'destructive';
  if (action === 'OVERRIDE') return 'default';
  return 'secondary';
}

/** A single immutable audit record row (Req 20.1). */
function AuditRow({ entry }: { entry: AuditLogEntry }) {
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle className="text-sm">
          {entry.entity}
          {entry.entityId ? (
            <span className="ml-1 text-muted-foreground">
              · {entry.entityId.slice(0, 8)}
            </span>
          ) : null}
        </CardTitle>
        <Badge variant={actionVariant(entry.action)}>{entry.action}</Badge>
      </CardHeader>
      <CardContent className="space-y-1 text-sm text-muted-foreground">
        <p>
          {/* Timestamps are stored UTC and displayed in Asia/Kolkata (Req 24.1). */}
          {formatInKolkata(entry.createdAt, {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}
        </p>
        <p>
          Acting user:{' '}
          {entry.actingUserId ? entry.actingUserId.slice(0, 8) : 'system'}
        </p>
        {entry.metadata ? (
          <pre className="overflow-x-auto rounded-md bg-muted/40 p-2 text-xs">
            {JSON.stringify(entry.metadata, null, 2)}
          </pre>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * Admin Audit Log page (Req 20). A read-only view of the append-only Audit_Log:
 * authentication events, permission-denied events, lot backward overrides, and
 * data modifications. Supports filtering by action and paginating; there is no
 * edit/delete action because the log is immutable (Req 20.2).
 */
export function AuditLogPage() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<AuditActionValue | ''>('');

  const { data, isLoading, isError, error, refetch } = useAuditLog({
    page,
    pageSize: PAGE_SIZE,
    action: action || undefined,
  });

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Audit Log
          <span className="ml-2 text-foreground">({total})</span>
        </h2>
        <label className="text-sm">
          Action
          <select
            className="ml-2 rounded-md border px-2 py-1 text-sm"
            value={action}
            onChange={(e) => {
              setPage(1);
              setAction((e.target.value as AuditActionValue | '') ?? '');
            }}
          >
            <option value="">All</option>
            {(AuditAction.options as AuditActionValue[]).map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading audit log…</p>
      ) : isError ? (
        <div className="space-y-3">
          <p className="text-sm text-destructive">
            Could not load the audit log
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
      ) : (data?.items ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">No audit records.</p>
      ) : (
        <div className="space-y-3">
          {(data?.items ?? []).map((entry) => (
            <AuditRow key={entry.id} entry={entry} />
          ))}
        </div>
      )}

      <div className="flex items-center justify-between">
        <Button
          variant="secondary"
          disabled={page <= 1 || isLoading}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
        >
          Previous
        </Button>
        <span className="text-sm text-muted-foreground">
          Page {page} of {totalPages}
        </span>
        <Button
          variant="secondary"
          disabled={page >= totalPages || isLoading}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
