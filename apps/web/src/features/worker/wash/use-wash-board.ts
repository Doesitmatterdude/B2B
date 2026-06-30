import {
  lotBoardCardSchema,
  lotTransitionResultSchema,
  type LotBoardCard,
  type LotStatus,
  type LotTransitionResult,
} from '@bls/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/lib/api-client';

/** The wash-pipeline lifecycle columns rendered on the Kanban (Req 13.1). */
export const WASH_COLUMNS: LotStatus[] = ['WASHED', 'DRYING', 'IRONED'];

/** The next forward status for a wash-pipeline lot (null at IRONED → packing). */
export function nextWashStatus(status: LotStatus): LotStatus | null {
  if (status === 'WASHED') return 'DRYING';
  if (status === 'DRYING') return 'IRONED';
  return null;
}

/** Fetch lots in a given lifecycle status for one Kanban column (Req 13.1). */
export function useWashColumn(status: LotStatus) {
  return useQuery({
    queryKey: ['lots-board', status],
    queryFn: async (): Promise<LotBoardCard[]> => {
      const raw = await api.get<unknown>(
        `/lots?status=${encodeURIComponent(status)}`,
      );
      return z.array(lotBoardCardSchema).parse(raw);
    },
  });
}

/**
 * Advance a lot forward by exactly one status (Req 13.1, 13.2). Posts the
 * captured base version for optimistic-concurrency safety and refreshes the
 * affected board columns on success.
 */
export function useTransitionLot() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      lotId: string;
      targetStatus: LotStatus;
      baseVersion: number;
    }): Promise<LotTransitionResult> => {
      const raw = await api.post<unknown>(
        `/lots/${input.lotId}/transition`,
        { targetStatus: input.targetStatus, baseVersion: input.baseVersion },
        { idempotencyKey: undefined },
      );
      return lotTransitionResultSchema.parse(raw);
    },
    onSuccess: () => {
      for (const status of WASH_COLUMNS) {
        void queryClient.invalidateQueries({ queryKey: ['lots-board', status] });
      }
    },
  });
}
