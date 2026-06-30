import { dashboardSchema, type Dashboard } from '@bls/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';

/** How often the dashboard silently refetches to stay current (Req 17.4). */
export const DASHBOARD_REFETCH_MS = 15_000;

/**
 * Data hook for the operational dashboard (Req 17). Fetches the KPI cards,
 * today schedule, alert strip, and Laundry Pulse feed via TanStack Query and
 * validates the response with the shared `@bls/shared` schema so the API and web
 * app never drift.
 *
 * A background `refetchInterval` keeps the displayed KPI values current as the
 * underlying data changes (Req 17.4); `refetchIntervalInBackground` keeps the
 * live ticker moving even when the tab is not focused.
 */
export function useDashboard() {
  return useQuery({
    queryKey: ['dashboard'],
    queryFn: async (): Promise<Dashboard> => {
      const raw = await api.get<unknown>('/dashboard');
      return dashboardSchema.parse(raw);
    },
    refetchInterval: DASHBOARD_REFETCH_MS,
    refetchIntervalInBackground: true,
  });
}
