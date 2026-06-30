import { ApiError } from '@/lib/api-client';
import type { SyncSignal } from './queue-repo';

/**
 * Conflict + outcome classification for synchronization responses (Req 16.5,
 * 16.6, 16.8). Translates an `POST /sync` HTTP result (or thrown
 * {@link ApiError}) into the {@link SyncSignal} the queue reducer consumes.
 *
 * Mapping (design Offline Sync sequence):
 *  - `2xx` create   -> `applied`
 *  - `200` replay   -> `replayed`
 *  - `409 SYNC_VERSION_CONFLICT` -> `version-conflict` (base version stale, retain server)
 *  - `409 SYNC_CONFLICT`         -> `conflict` (server state changed, retain server)
 *  - `5xx` / network -> `transient` (eligible for bounded retry)
 *  - other `4xx`     -> `conflict` (non-retryable; surfaced for manual handling)
 */

/** Stable error code surfaced for an optimistic-concurrency version conflict. */
export const VERSION_CONFLICT_CODE = 'SYNC_VERSION_CONFLICT';
/** Stable error code surfaced when server state otherwise changed. */
export const CONFLICT_CODE = 'SYNC_CONFLICT';

/** Extract the stable application error `code` from a problem+json body. */
function errorCode(body: unknown): string | undefined {
  if (body && typeof body === 'object') {
    const code = (body as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

/** Is this signal a conflict that must be surfaced (server state retained)? */
export function isConflictSignal(signal: SyncSignal): boolean {
  return signal === 'conflict' || signal === 'version-conflict';
}

/**
 * Classify a successful sync response by its HTTP status into an outcome signal.
 * A `201` is a fresh apply; any other 2xx (notably `200`) is an idempotent
 * replay (Req 16.3, 16.4).
 */
export function signalForStatus(status: number): SyncSignal {
  return status === 201 ? 'applied' : 'replayed';
}

/**
 * Classify a successful sync response by its `outcome` field (Req 16.3, 16.4).
 * `APPLIED` is a fresh application; `REPLAYED` is an idempotent no-op.
 */
export function signalForOutcome(outcome: 'APPLIED' | 'REPLAYED'): SyncSignal {
  return outcome === 'APPLIED' ? 'applied' : 'replayed';
}

/**
 * Classify a thrown error from `POST /sync` into a {@link SyncSignal}. Network
 * errors and `5xx` are transient (retryable); `409` conflicts are surfaced and
 * the server state retained; other `4xx` are treated as non-retryable conflicts.
 */
export function signalForError(error: unknown): SyncSignal {
  if (error instanceof ApiError) {
    if (error.status >= 500) return 'transient';
    if (error.status === 409) {
      return errorCode(error.body) === VERSION_CONFLICT_CODE
        ? 'version-conflict'
        : 'conflict';
    }
    return 'conflict';
  }
  // Network failure / fetch rejection: retry within the bounded budget.
  return 'transient';
}
