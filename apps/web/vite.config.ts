import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Vite configuration for the BLS web app (single React app serving both the
 * Admin portal and the worker PWA, design "Frontend Architecture").
 *
 * The worker app is a Progressive Web App: `vite-plugin-pwa` wires Workbox to
 * precache the built shell and auto-register a service worker so field workers
 * can launch and operate the app offline (offline count/media queues land in
 * task 15). `injectRegister: 'auto'` injects the registration code at build
 * time, so no manual `register-sw` import is needed in this milestone.
 *
 * Path aliases mirror the workspace tsconfig: `@/*` -> `src/*` and `@bls/shared`
 * resolves to the shared Zod schema/enum package source so the web app and API
 * validate against the exact same definitions.
 */
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src/pwa',
      filename: 'service-worker.ts',
      registerType: 'autoUpdate',
      injectRegister: null,
      includeAssets: ['icons/icon.svg'],
      manifest: false,
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@bls/shared': fileURLToPath(
        new URL('../../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
