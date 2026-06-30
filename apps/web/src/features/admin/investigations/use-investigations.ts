import {
  investigationSchema,
  type Investigation,
  type InvestigationStatusValue,
} from '@bls/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/lib/api-client';

/**
 * Data hooks for the Admin Investigations page (Req 14). Fetches the case list
 * and changes a case's status via TanStack Query, validating every response with
 * the shared `@bls/shared` schema so the API and web app never drift.
 */

/** Fetch all investigation cases for the tenant (Req 14.1). */
export function useInvestigations() {
  return useQuery({
    queryKey: ['investigations'],
    queryFn: async (): Promise<Investigation[]> => {
      const raw = await api.get<unknown>('/investigations');
      return z.array(investigationSchema).parse(raw);
    },
  });
}

/**
 * Change an investigation's status along a legal transition (Req 14.3-14.5).
 * Refreshes the case list on success; an illegal transition is rejected by the
 * server with `INVALID_TRANSITION` and surfaced to the caller.
 */
export function useChangeInvestigationStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      id: string;
      toStatus: InvestigationStatusValue;
      note?: string;
    }): Promise<Investigation> => {
      const raw = await api.patch<unknown>(
        `/investigations/${input.id}/status`,
        { toStatus: input.toStatus, note: input.note },
      );
      return investigationSchema.parse(raw);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['investigations'] });
    },
  });
}
