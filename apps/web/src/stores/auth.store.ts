import type { Role } from '@bls/shared';
import { create } from 'zustand';

/** The authenticated principal derived from the session (role drives routing). */
export interface AuthUser {
  id: string;
  role: Role;
  displayName: string;
}

interface AuthState {
  /**
   * The JWT access token. Held in memory ONLY (never localStorage/cookie) per
   * Req 1.13 — the long-lived refresh token lives in an httpOnly cookie and is
   * never readable by client scripts.
   */
  accessToken: string | null;
  /** CSRF token echoed (double-submit) on cookie-authenticated mutations. */
  csrfToken: string | null;
  user: AuthUser | null;
  /** True until the initial silent-refresh attempt has resolved. */
  bootstrapping: boolean;

  setSession: (input: {
    accessToken: string;
    csrfToken: string;
    user: AuthUser;
  }) => void;
  setAccessToken: (accessToken: string) => void;
  setBootstrapped: () => void;
  clear: () => void;
}

/**
 * Authentication state for the SPA. Deliberately NOT persisted: the access
 * token is kept exclusively in memory (Req 1.13) so a stolen storage snapshot
 * cannot yield a usable token. On reload the app silently re-establishes the
 * session from the httpOnly refresh cookie via `/auth/refresh`.
 */
export const useAuthStore = create<AuthState>((set) => ({
  accessToken: null,
  csrfToken: null,
  user: null,
  bootstrapping: true,

  setSession: ({ accessToken, csrfToken, user }) =>
    set({ accessToken, csrfToken, user, bootstrapping: false }),
  setAccessToken: (accessToken) => set({ accessToken }),
  setBootstrapped: () => set({ bootstrapping: false }),
  clear: () =>
    set({ accessToken: null, csrfToken: null, user: null, bootstrapping: false }),
}));

/** Imperative snapshot accessors for use outside React (e.g. the api-client). */
export const authStore = {
  getState: useAuthStore.getState,
  setState: useAuthStore.setState,
};
