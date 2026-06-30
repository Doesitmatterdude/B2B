import { registerSW } from 'virtual:pwa-register';
import { drainCountQueue, refreshTallies } from '@/pwa/sync-queue';
import { syncStore } from '@/stores/sync.store';

/**
 * Service-worker registration + reconnect-driven sync (Requirement 16.2).
 *
 * Two complementary mechanisms ensure offline count entries synchronize after
 * connectivity returns:
 *  1. The service worker's Workbox Background Sync queue (`service-worker.ts`)
 *     replays failed `POST /sync` requests when the browser regains network.
 *  2. This foreground listener begins draining the IndexedDB count queue within
 *     30 seconds of an `online` event (immediately, with a 30s upper-bound
 *     safety timer), keeping the in-app UI tallies fresh.
 */

/** Upper bound (ms) within which draining must begin after reconnect (Req 16.2). */
export const RECONNECT_SYNC_DELAY_MS = 30_000;

let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

/** Begin draining now, cancelling any pending safety timer. */
function drainNow(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  void drainCountQueue();
}

/**
 * Schedule a drain to begin within {@link RECONNECT_SYNC_DELAY_MS} of reconnect.
 * Called on the `online` event: it triggers an immediate drain (well within the
 * 30s requirement) and arms a safety timer in case the immediate attempt is
 * pre-empted.
 */
export function scheduleReconnectDrain(): void {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(drainNow, RECONNECT_SYNC_DELAY_MS);
  // Begin immediately; the timer is only an upper-bound guarantee.
  void drainCountQueue().finally(() => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  });
}

/**
 * Wire connectivity listeners and register the service worker. Call once during
 * app bootstrap. On reconnect it updates the sync store and begins draining the
 * count queue within 30s (Req 16.2); on disconnect it flips the offline flag.
 */
export function registerOfflineSync(): void {
  if (typeof window === 'undefined') return;

  registerSW({ immediate: true });

  window.addEventListener('online', () => {
    syncStore.getState().setOnline(true);
    scheduleReconnectDrain();
  });
  window.addEventListener('offline', () => {
    syncStore.getState().setOnline(false);
  });

  // Reflect initial connectivity + tallies.
  syncStore.getState().setOnline(navigator.onLine);
  void refreshTallies();
  if (navigator.onLine) void drainCountQueue();
}
