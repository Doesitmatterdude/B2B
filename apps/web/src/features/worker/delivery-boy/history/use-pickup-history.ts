import { countLinesGrandTotal } from '@bls/shared';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { ApiError, api } from '@/lib/api-client';
import { allCountEntries } from '@/offline/queue-repo';
import {
  mergePickupHistory,
  type LocalPickup,
  type PickupHistoryEntry,
  type ServerPickup,
} from './history';

/**
 * Pickup history data hook (Req 8.5, 16.6). Combines two sources:
 *  1. SERVER — the worker's past Stage 1 pickups, fetched best-effort via
 *     TanStack Query from the existing `GET /lots` queue endpoint filtered to
 *     `COLLECTED` (the Stage 1 status). This endpoint lands with the lots module
 *     in a later milestone; until then the request degrades gracefully to an
 *     empty server list (see {@link fetchServerPickups}) so the view still shows
 *     the worker's locally-recorded pickups. No new backend endpoint is added
 *     here.
 *  2. LOCAL — offline Stage 1 submissions still in the IndexedDB count queue,
 *     surfaced with their sync lifecycle (pending / synced / conflict / failed).
 *
 * The two are merged + ordered by {@link mergePickupHistory}.
 */

/**
 * Lenient wire shape for a server pickup row. The lots-queue response shape is
 * finalized in a later milestone, so we parse defensively: only the fields the
 * history view needs are required, and unknown keys are ignored.
 */
const serverPickupSchema = z
  .object({
    lotId: z.string().optional(),
    id: z.string().optional(),
    idempotencyKey: z.string().nullish(),
    clientId: z.string(),
    clientName: z.string().nullish(),
    stage1At: z.string().nullish(),
    recordedAt: z.string().nullish(),
    grandTotal: z.number().int().nonnegative().optional(),
  })
  .passthrough();

const serverPickupListSchema = z.array(serverPickupSchema);

function toServerPickup(
  row: z.infer<typeof serverPickupSchema>,
): ServerPickup | null {
  const lotId = row.lotId ?? row.id;
  const recordedAt = row.stage1At ?? row.recordedAt;
  if (!lotId || !recordedAt) return null;
  return {
    lotId,
    idempotencyKey: row.idempotencyKey ?? null,
    clientId: row.clientId,
    clientName: row.clientName ?? null,
    recordedAt,
    grandTotal: row.grandTotal ?? 0,
  };
}

/**
 * Fetch the worker's server-side Stage 1 pickups. Returns an empty list (rather
 * than throwing) when the endpoint is not yet available so the history view
 * always renders the locally-recorded pickups.
 */
export async function fetchServerPickups(): Promise<ServerPickup[]> {
  try {
    const raw = await api.get<unknown>('/lots?status=COLLECTED');
    const parsed = serverPickupListSchema.safeParse(raw);
    if (!parsed.success) return [];
    return parsed.data
      .map(toServerPickup)
      .filter((p): p is ServerPickup => p !== null);
  } catch (err) {
    // The lots-queue endpoint may not exist yet (404) or the worker may be
    // offline — fall back to local-only history rather than surfacing an error.
    if (err instanceof ApiError) return [];
    return [];
  }
}

/** Read the offline Stage 1 (CREATE_LOT) submissions from the count queue. */
export async function readLocalPickups(): Promise<LocalPickup[]> {
  const entries = await allCountEntries();
  const pickups: LocalPickup[] = [];
  for (const entry of entries) {
    const payload = entry.payload;
    // Only Stage 1 pickup creates belong in the pickup history.
    if (!payload || payload.op !== 'CREATE_LOT') continue;
    pickups.push({
      idempotencyKey: entry.idempotencyKey,
      clientId: payload.submission.clientId,
      recordedAt: entry.recordedAt,
      grandTotal: countLinesGrandTotal(payload.submission.lines),
      state: entry.state,
      lastError: entry.lastError,
    });
  }
  return pickups;
}

export interface UsePickupHistoryResult {
  entries: PickupHistoryEntry[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

/**
 * Load and merge the worker's pickup history. The server query is best-effort
 * (never blocks the local list); the local query reads the IndexedDB count
 * queue. Both refetch on demand.
 */
export function usePickupHistory(): UsePickupHistoryResult {
  const serverQuery = useQuery({
    queryKey: ['pickup-history', 'server'],
    queryFn: fetchServerPickups,
  });

  const localQuery = useQuery({
    queryKey: ['pickup-history', 'local'],
    queryFn: readLocalPickups,
  });

  const entries = mergePickupHistory(
    serverQuery.data ?? [],
    localQuery.data ?? [],
  );

  return {
    entries,
    isLoading: serverQuery.isLoading || localQuery.isLoading,
    isError: localQuery.isError,
    error: localQuery.error,
    refetch: () => {
      void serverQuery.refetch();
      void localQuery.refetch();
    },
  };
}
