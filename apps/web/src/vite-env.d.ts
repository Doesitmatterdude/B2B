/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

/**
 * Typed access to the subset of build-time environment variables the web app
 * reads. `VITE_API_BASE_URL` lets the API base be overridden per environment;
 * it defaults to a relative `/api` (reverse-proxied by nginx) when unset.
 */
interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
