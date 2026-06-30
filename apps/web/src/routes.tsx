import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminLayout } from '@/app/AdminLayout';
import { WorkerLayout } from '@/app/WorkerLayout';
import { Placeholder } from '@/components/Placeholder';
import { LoginPage } from '@/features/auth/LoginPage';
import { DashboardPage } from '@/features/admin/dashboard/DashboardPage';
import { InvestigationsPage } from '@/features/admin/investigations/InvestigationsPage';
import { ComplaintsPage } from '@/features/admin/complaints/ComplaintsPage';
import { ReportsPage } from '@/features/admin/analytics/ReportsPage';
import { AuditLogPage } from '@/features/admin/audit/AuditLogPage';
import { HistoryPage } from '@/features/worker/delivery-boy/history/HistoryPage';
import { TodayPage } from '@/features/worker/delivery-boy/today/TodayPage';
import { TaggingQueue } from '@/features/worker/tagger/TaggingQueue';
import { PackerQueue } from '@/features/worker/packer/PackerQueue';
import { WashBoard } from '@/features/worker/wash/WashBoard';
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
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="clients" element={<Placeholder title="Clients" />} />
          <Route path="schedules" element={<Placeholder title="Schedules" />} />
          <Route path="investigations" element={<InvestigationsPage />} />
          <Route path="complaints" element={<ComplaintsPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="audit" element={<AuditLogPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/admin/dashboard" replace />} />
      </Routes>
    );
  }

  // Worker roles (Delivery_Boy / Tagger / Packer) share the worker PWA shell.
  const workerHome =
    user.role === 'TAGGER'
      ? '/worker/tagging'
      : user.role === 'PACKER'
        ? '/worker/packing'
        : '/worker/today';
  return (
    <Routes>
      <Route path="/worker" element={<WorkerLayout />}>
        <Route index element={<Navigate to={workerHome} replace />} />
        <Route path="today" element={<TodayPage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="tagging" element={<TaggingQueue />} />
        <Route path="packing" element={<PackerQueue />} />
        <Route path="wash" element={<WashBoard />} />
      </Route>
      <Route path="*" element={<Navigate to={workerHome} replace />} />
    </Routes>
  );
}
