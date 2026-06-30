import { useCallback, useEffect } from 'react';
import {
  authSessionSchema,
  type AdminLogin,
  type AuthSession,
  type OtpVerify,
} from '@bls/shared';
import { api, refreshSession } from '@/lib/api-client';
import { userFromAccessToken } from '@/lib/jwt';
import { useAuthStore } from '@/stores/auth.store';

/**
 * Authentication facade for the UI (Req 1). Wraps the auth endpoints and keeps
 * the in-memory session store in sync:
 *
 *  - `bootstrap()` runs once on app start to silently re-establish a session
 *    from the httpOnly refresh cookie (the access token is never persisted —
 *    Req 1.13), so a reload doesn't force a re-login.
 *  - `adminLogin` / `requestOtp` / `verifyOtp` perform the respective flows and,
 *    on success, populate the store with the in-memory access + CSRF tokens and
 *    the role-bearing principal decoded from the access JWT.
 *  - `logout` revokes the refresh family server-side and clears local state.
 */
export function useAuth() {
  const store = useAuthStore();

  const applySession = useCallback((session: AuthSession) => {
    const user = userFromAccessToken(session.accessToken);
    if (!user) {
      useAuthStore.getState().clear();
      throw new Error('Received an unreadable access token');
    }
    useAuthStore.getState().setSession({
      accessToken: session.accessToken,
      csrfToken: session.csrfToken,
      user,
    });
  }, []);

  const adminLogin = useCallback(
    async (credentials: AdminLogin) => {
      const session = authSessionSchema.parse(
        await api.post<AuthSession>('/auth/login', credentials),
      );
      applySession(session);
    },
    [applySession],
  );

  const requestOtp = useCallback(async (phone: string) => {
    await api.post('/auth/otp/request', { phone });
  }, []);

  const verifyOtp = useCallback(
    async (input: OtpVerify) => {
      const session = authSessionSchema.parse(
        await api.post<AuthSession>('/auth/otp/verify', input),
      );
      applySession(session);
    },
    [applySession],
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } finally {
      useAuthStore.getState().clear();
    }
  }, []);

  const bootstrap = useCallback(async () => {
    const ok = await refreshSession();
    const { accessToken } = useAuthStore.getState();
    if (ok && accessToken) {
      const user = userFromAccessToken(accessToken);
      if (user) {
        useAuthStore.setState({ user });
      }
    }
    useAuthStore.getState().setBootstrapped();
  }, []);

  return {
    user: store.user,
    accessToken: store.accessToken,
    isAuthenticated: store.user !== null && store.accessToken !== null,
    bootstrapping: store.bootstrapping,
    adminLogin,
    requestOtp,
    verifyOtp,
    logout,
    bootstrap,
  };
}

/** Run the one-time silent session bootstrap on mount (Req 1.13). */
export function useAuthBootstrap(): boolean {
  const bootstrapping = useAuthStore((s) => s.bootstrapping);
  const bootstrap = useAuth().bootstrap;
  useEffect(() => {
    void bootstrap();
    // bootstrap is stable (useCallback with no deps); run exactly once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return bootstrapping;
}
