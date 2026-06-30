import {
  auditLogPageSchema,
  type AuditAction as AuditActionValue,
  type AuditLogPage,
} from '@bls/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';

/**
 * Data hook for the Admin Audit Log page (Req 20.1). Reads the append-only
 * Audit_Log via the Admin-only `GET /audit` endpoint with optional action filter
 * and pagination, validating the response with the shared `@bls/shared` schema.
 * The log is read-only by design — there is intentionally no mutation hook.
 */
export interface AuditLogQuery {
  page: number;
  pageSize: number;
  action?: AuditActionValue;
}

/** Fetch a page of audit records for the tenant (Req 20.1). */
export function useAuditLog(query: AuditLogQuery) {
  const params = new URLSearchParams();
  params.set('page', String(query.page));
  params.set('pageSize', String(query.pageSize));
  if (query.action) params.set('action', query.action);

  return useQuery({
    queryKey: ['audit', query.page, query.pageSize, query.action ?? 'ALL'],
    queryFn: async (): Promise<AuditLogPage> => {
      const raw = await api.get<unknown>(`/audit?${params.toString()}`);
      return auditLogPageSchema.parse(raw);
    },
  });
}
