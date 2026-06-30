import {
  taggingLotViewSchema,
  taggingQueueItemSchema,
  type TaggingLotView,
  type TaggingQueueItem,
} from '@bls/shared';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/lib/api-client';

/**
 * Fetch the Tagger incoming queue (lots awaiting tagging — Req 9.1) via TanStack
 * Query. The response is validated with the shared schema so the API and web app
 * never drift on the wire shape.
 */
export function useTaggingQueue() {
  return useQuery({
    queryKey: ['tagging-queue'],
    queryFn: async (): Promise<TaggingQueueItem[]> => {
      const raw = await api.get<unknown>('/tagger/queue');
      return z.array(taggingQueueItemSchema).parse(raw);
    },
  });
}

/** Fetch a single lot's expected-vs-actual tagging view (Req 9.2). */
export function useTaggingLot(lotId: string) {
  return useQuery({
    queryKey: ['tagging-lot', lotId],
    queryFn: async (): Promise<TaggingLotView> => {
      const raw = await api.get<unknown>(`/lots/${lotId}/tagging`);
      return taggingLotViewSchema.parse(raw);
    },
  });
}
