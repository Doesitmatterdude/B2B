/**
 * Pure presentation logic for the offline/pending/failed sync badge
 * (Requirement 16.6). Kept separate from the React component so the
 * status-derivation rules are unit testable.
 */

/** The visual status the badge renders. */
export type SyncBadgeStatus =
  | 'offline'
  | 'failed'
  | 'conflict'
  | 'pending'
  | 'syncing'
  | 'synced';

export interface SyncBadgeInput {
  online: boolean;
  syncing: boolean;
  pending: number;
  conflicts: number;
  failed: number;
}

export interface SyncBadgeView {
  status: SyncBadgeStatus;
  label: string;
  /** Maps to the shared Badge `variant`. */
  variant: 'default' | 'secondary' | 'destructive' | 'outline';
}

/**
 * Derive the badge status from sync state, in priority order:
 * offline > failed > conflict > syncing > pending > synced. Offline takes
 * precedence so the worker always knows connectivity is the blocker; failures
 * and conflicts (which retain server state) outrank in-progress/pending so they
 * are never hidden behind a transient "syncing" state.
 */
export function deriveSyncBadge(input: SyncBadgeInput): SyncBadgeView {
  if (!input.online) {
    return { status: 'offline', label: 'Offline', variant: 'secondary' };
  }
  if (input.failed > 0) {
    return {
      status: 'failed',
      label: `${input.failed} failed`,
      variant: 'destructive',
    };
  }
  if (input.conflicts > 0) {
    return {
      status: 'conflict',
      label: `${input.conflicts} conflict${input.conflicts === 1 ? '' : 's'}`,
      variant: 'destructive',
    };
  }
  if (input.syncing) {
    return { status: 'syncing', label: 'Syncing…', variant: 'default' };
  }
  if (input.pending > 0) {
    return {
      status: 'pending',
      label: `${input.pending} pending`,
      variant: 'outline',
    };
  }
  return { status: 'synced', label: 'Synced', variant: 'secondary' };
}
