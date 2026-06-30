import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api-client';

/**
 * Shared TanStack Query client. Auth (401) failures are not retried here — the
 * api-client already performs a single silent token refresh, so a surfaced 401
 * is terminal. Other failures get a small bounded retry. Field workers are
 * frequently on flaky connections, so cached data stays "fresh" briefly to
 * avoid redundant refetches.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (error instanceof ApiError && error.status === 401) return false;
        return failureCount < 2;
      },
    },
    mutations: {
      retry: false,
    },
  },
});
