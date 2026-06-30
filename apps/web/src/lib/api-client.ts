import { CSRF_HEADER_NAME, authSessionSchema } from '@bls/shared';
import { authStore } from '@/stores/auth.store';

/** Base URL for the API; defaults to the nginx-proxied `/api` prefix. */
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api';

/** HTTP methods that mutate state and therefore require a CSRF token. */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Error thrown for non-2xx API responses, carrying the parsed problem body. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiRequestOptions extends RequestInit {
  /** JSON-serialisable request body (sent as `application/json`). */
  json?: unknown;
  /**
   * Idempotency-Key for unsafe, retryable submissions (count/sync writes).
   * Sent verbatim in the `Idempotency-Key` header so the server can dedupe
   * repeated submissions of the same logical operation (Req 8.9, 16.3).
   */
  idempotencyKey?: string;
  /** Internal guard so a refreshed request is only retried once. */
  _retried?: boolean;
}

/**
 * Single-flight refresh: concurrent 401s share one in-flight `/auth/refresh`
 * call rather than each firing their own (which would race the one-time-use
 * rotation in Req 1.11 and revoke the family).
 */
let refreshPromise: Promise<boolean> | null = null;

function buildHeaders(method: string, options: ApiRequestOptions): Headers {
  const headers = new Headers(options.headers);
  const { accessToken, csrfToken } = authStore.getState();

  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }
  if (options.json !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  // CSRF double-submit on cookie-authenticated mutating requests (Req 1.13).
  if (MUTATING_METHODS.has(method) && csrfToken) {
    headers.set(CSRF_HEADER_NAME, csrfToken);
  }
  if (options.idempotencyKey) {
    headers.set('Idempotency-Key', options.idempotencyKey);
  }
  return headers;
}

/**
 * Attempt to silently refresh the access token using the httpOnly refresh
 * cookie. Updates the in-memory access + CSRF tokens on success. Returns
 * whether a usable session was obtained.
 */
export async function refreshSession(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const { csrfToken } = authStore.getState();
        const headers = new Headers();
        if (csrfToken) headers.set(CSRF_HEADER_NAME, csrfToken);

        const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers,
        });
        if (!res.ok) {
          authStore.getState().clear();
          return false;
        }
        const session = authSessionSchema.parse(await res.json());
        authStore.setState({
          accessToken: session.accessToken,
          csrfToken: session.csrfToken,
        });
        return true;
      } catch {
        authStore.getState().clear();
        return false;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

/**
 * Core fetch wrapper used by every API call. Sends cookies, attaches the
 * in-memory bearer token, CSRF header and optional Idempotency-Key, and
 * transparently refreshes once on a 401 before retrying the original request.
 */
export async function apiFetch<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = buildHeaders(method, options);

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    method,
    headers,
    credentials: 'include',
    body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
  });

  // Transparent single-retry after a silent refresh on token expiry (Req 1.5, 1.6).
  if (res.status === 401 && !options._retried) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return apiFetch<T>(path, { ...options, _retried: true });
    }
  }

  if (!res.ok) {
    const body = await safeJson(res);
    throw new ApiError(res.status, errorMessage(body, res.statusText), body);
  }

  if (res.status === 204) return undefined as T;
  return (await safeJson(res)) as T;
}

/** Convenience helpers mirroring the common HTTP verbs. */
export const api = {
  get: <T>(path: string, options?: ApiRequestOptions) =>
    apiFetch<T>(path, { ...options, method: 'GET' }),
  post: <T>(path: string, json?: unknown, options?: ApiRequestOptions) =>
    apiFetch<T>(path, { ...options, method: 'POST', json }),
  patch: <T>(path: string, json?: unknown, options?: ApiRequestOptions) =>
    apiFetch<T>(path, { ...options, method: 'PATCH', json }),
  put: <T>(path: string, json?: unknown, options?: ApiRequestOptions) =>
    apiFetch<T>(path, { ...options, method: 'PUT', json }),
  delete: <T>(path: string, options?: ApiRequestOptions) =>
    apiFetch<T>(path, { ...options, method: 'DELETE' }),
};

async function safeJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const detail = record.detail ?? record.message ?? record.title;
    if (typeof detail === 'string') return detail;
  }
  return fallback;
}
