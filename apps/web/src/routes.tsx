import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminLayout } from '@/app/AdminLayout';
import { WorkerLayout } from '@/app/WorkerLayout';
import { Placeholder } from '@/components/Placeholder';
import { LoginPage } from '@/features/auth/LoginPage';
import { HistoryPage } from '@/features/worker/delivery-boy/history/HistoryPage';
import { TodayPage } from '@/features/worker/delivery-boy/today/TodayPage';
import { useAuth } from '@/hooks/use-auth';

/**
 * Role-aware routing (Req 1.6). A single React app serves both experiences:
 * after login the user's role selects which shell + route tree renders — the
 * Admin portal for ADMIN, or the worker PWA for the field/plant roles. The
 * server's RBAC + RLS remain the authoritative guard; this client-side split is
 * purely for navigation/UX.
 */
export function AppRoutes() {
  const { isAuthenticated, user } = useAuth();

  if (!isAuthenticated || !user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  if (user.role === 'ADMIN') {
    return (
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<Navigate to="/admin/dashboard" replace />} />
          <Route path="dashboard" element={<Placeholder title="Dashboard" />} />
          <Route path="clients" element={<Placeholder title="Clients" />} />
          <Route path="schedules" element={<Placeholder title="Schedules" />} />
        </Route>
        <Route path="*" element={<Navigate to="/admin/dashboard" replace />} />
      </Routes>
    );
  }

  // Worker roles (Delivery_Boy / Tagger / Packer) share the worker PWA shell.
  return (
    <Routes>
      <Route path="/worker" element={<WorkerLayout />}>
        <Route index element={<Navigate to="/worker/today" replace />} />
        <Route path="today" element={<TodayPage />} />
        <Route path="history" element={<HistoryPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/worker/today" replace />} />
    </Routes>
  );
}
