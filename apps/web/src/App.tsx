import { BrowserRouter } from 'react-router-dom';
import { AppRoutes } from '@/routes';
import { useAuthBootstrap } from '@/hooks/use-auth';

/**
 * Application root. Runs the one-time silent session bootstrap (re-establishing
 * a session from the httpOnly refresh cookie, Req 1.13) and shows a splash until
 * it resolves so the role-aware router doesn't flash the login screen for an
 * already-authenticated user. Routing lives in {@link AppRoutes}.
 */
export function App() {
  const bootstrapping = useAuthBootstrap();

  if (bootstrapping) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    );
  }

  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
