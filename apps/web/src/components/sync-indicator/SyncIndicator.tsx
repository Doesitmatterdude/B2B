import { Badge } from '@/components/ui/badge';
import { useSyncStore } from '@/stores/sync.store';
import { deriveSyncBadge } from './sync-indicator';

/**
 * Offline / pending / failed sync badge (Requirement 16.6). Subscribes to the
 * sync store and renders the derived status pill so a field worker always knows
 * whether their captured counts are queued, syncing, conflicted, or failed.
 */
export function SyncIndicator() {
  const online = useSyncStore((s) => s.online);
  const syncing = useSyncStore((s) => s.syncing);
  const pending = useSyncStore((s) => s.pending);
  const conflicts = useSyncStore((s) => s.conflicts);
  const failed = useSyncStore((s) => s.failed);

  const view = deriveSyncBadge({ online, syncing, pending, conflicts, failed });

  return (
    <Badge variant={view.variant} aria-label={`Sync status: ${view.label}`}>
      {view.label}
    </Badge>
  );
}
