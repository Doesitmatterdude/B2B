import {
  reportSchema,
  type ExportFormat,
  type Report,
  type ReportType,
} from '@bls/shared';
import { useQuery } from '@tanstack/react-query';
import { api, refreshSession } from '@/lib/api-client';
import { authStore } from '@/stores/auth.store';

/** Base URL for the API; mirrors the api-client default (`/api` via nginx). */
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api';

/**
 * Data hook for an Admin analytics report (Req 18.1). Fetches the chart-ready
 * report via TanStack Query and validates the response with the shared
 * `@bls/shared` schema so the API and web app never drift.
 */
export function useReport(type: ReportType) {
  return useQuery({
    queryKey: ['report', type],
    queryFn: async (): Promise<Report> => {
      const raw = await api.get<unknown>(`/reports/${type}`);
      return reportSchema.parse(raw);
    },
  });
}

/**
 * Download a report export (Req 18.3) as a CSV or PDF file. Performs an
 * authenticated fetch (bearer token + cookies), retries once after a silent
 * refresh on 401, then saves the returned blob via a temporary object URL.
 */
export async function downloadReportExport(
  type: ReportType,
  fmt: ExportFormat,
): Promise<void> {
  const url = `${API_BASE_URL}/reports/${type}/export?fmt=${fmt}`;

  const fetchOnce = async (): Promise<Response> => {
    const headers = new Headers();
    const { accessToken } = authStore.getState();
    if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
    return fetch(url, { method: 'GET', credentials: 'include', headers });
  };

  let res = await fetchOnce();
  if (res.status === 401 && (await refreshSession())) {
    res = await fetchOnce();
  }
  if (!res.ok) {
    throw new Error(`Export failed (${res.status})`);
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filenameFrom(res) ?? `${type}.${fmt}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** Extract the server-suggested filename from the Content-Disposition header. */
function filenameFrom(res: Response): string | null {
  const header = res.headers.get('Content-Disposition');
  const match = header?.match(/filename="?([^"]+)"?/i);
  return match?.[1] ?? null;
}
