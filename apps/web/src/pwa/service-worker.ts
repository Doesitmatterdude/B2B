/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import { NetworkOnly } from 'workbox-strategies';
import { BackgroundSyncPlugin } from 'workbox-background-sync';

/**
 * Worker PWA service worker (Requirement 16). Built via `vite-plugin-pwa`'s
 * `injectManifest` strategy.
 *
 * Responsibilities:
 *  - Precache the built app shell so the worker app launches offline.
 *  - Register a Workbox **Background Sync** queue for `POST /sync` so that, when
 *    a submission is made while offline (or fails transiently), the browser
 *    replays it automatically when connectivity returns — beginning within the
 *    browser's background-sync window (Req 16.2). The in-app reconnect drain
 *    (`register-sw.ts`) is the foreground counterpart that guarantees draining
 *    begins within 30 seconds of reconnect.
 *
 * NOTE: this file runs in the ServiceWorkerGlobalScope and is bundled by
 * vite-plugin-pwa (esbuild), not by the app's `tsc` typecheck.
 */

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

self.skipWaiting();
clientsClaim();

// Precache the build manifest injected at build time.
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

/**
 * Background Sync queue for offline count submissions. Failed `POST /sync`
 * requests are retained and retried for up to 24 hours by the browser; the
 * server's `(tenantId, idempotencyKey)` dedupe keeps replays idempotent
 * (Req 16.3, 16.4).
 */
const syncQueue = new BackgroundSyncPlugin('bls-sync-queue', {
  maxRetentionTime: 24 * 60, // minutes
});

registerRoute(
  ({ url, request }) =>
    request.method === 'POST' && url.pathname.endsWith('/sync'),
  new NetworkOnly({ plugins: [syncQueue] }),
  'POST',
);
