import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * Vitest configuration for the web app's component/unit tests.
 *
 * Tests run in a `jsdom` environment so React components can render and be
 * asserted against with Testing Library. `setup.ts` registers the
 * `@testing-library/jest-dom` matchers. Aliases mirror `vite.config.ts` so test
 * imports resolve identically to the app build.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@bls/shared': fileURLToPath(
        new URL('../../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    globals: false,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['src/pwa/service-worker.ts'],
    css: false,
  },
});
