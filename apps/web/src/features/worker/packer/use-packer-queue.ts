import {
  packerQueueItemSchema,
  packingReconciliationViewSchema,
  type PackerQueueItem,
  type PackingReconciliationView,
} from '@bls/shared';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/lib/api-client';
import { orderPackerQueue } from './packing';

/**
 * Fetch the Packer queue (lots awaiting packing — Req 10.1) via TanStack Query.
 * The response is validated with the shared schema and ordered Hotel-first then
 * earliest Stage 1 with the shared {@link orderPackerQueue} helper so the API
 * and web app never drift on the wire shape or the ordering rule.
 */
export function usePackerQueue() {
  return useQuery({
    queryKey: ['packer-queue'],
    queryFn: async (): Promise<PackerQueueItem[]> => {
      const raw = await api.get<unknown>('/packer/queue');
      return orderPackerQueue(z.array(packerQueueItemSchema).parse(raw));
    },
  });
}

/** Fetch a single lot's three-way reconciliation view (Req 10.2-10.6). */
export function usePackingLot(lotId: string) {
  return useQuery({
    queryKey: ['packing-lot', lotId],
    queryFn: async (): Promise<PackingReconciliationView> => {
      const raw = await api.get<unknown>(`/lots/${lotId}/packing`);
      return packingReconciliationViewSchema.parse(raw);
    },
  });
}
