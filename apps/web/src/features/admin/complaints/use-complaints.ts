import {
  complaintSchema,
  type Complaint,
  type ComplaintStatus as ComplaintStatusValue,
  type ComplaintType as ComplaintTypeValue,
} from '@bls/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/lib/api-client';

/**
 * Data hooks for the Admin Complaints page (Req 15). Fetches the complaint log,
 * logs a new complaint on behalf of a client, and changes a complaint's status,
 * validating every response with the shared `@bls/shared` schema.
 */

/** Fetch the complaint log for the tenant (Req 15). */
export function useComplaints() {
  return useQuery({
    queryKey: ['complaints'],
    queryFn: async (): Promise<Complaint[]> => {
      const raw = await api.get<unknown>('/complaints');
      return z.array(complaintSchema).parse(raw);
    },
  });
}

/** Log a complaint on behalf of a client (Req 15.1). */
export function useCreateComplaint() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      clientId: string;
      type: ComplaintTypeValue;
      detail?: string;
    }): Promise<Complaint> => {
      const raw = await api.post<unknown>('/complaints', input);
      return complaintSchema.parse(raw);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['complaints'] });
    },
  });
}

/** Change a complaint's status (Req 15.2, 15.3). */
export function useChangeComplaintStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      id: string;
      status: ComplaintStatusValue;
    }): Promise<Complaint> => {
      const raw = await api.patch<unknown>(`/complaints/${input.id}/status`, {
        status: input.status,
      });
      return complaintSchema.parse(raw);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['complaints'] });
    },
  });
}
