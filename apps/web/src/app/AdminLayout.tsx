import { NavLink, Outlet } from 'react-router-dom';
import { AppHeader } from '@/components/layout/AppHeader';
import { cn } from '@/lib/cn';

/** Primary admin portal navigation (placeholder destinations land in later tasks). */
const NAV = [
  { to: '/admin/dashboard', label: 'Dashboard' },
  { to: '/admin/clients', label: 'Clients' },
  { to: '/admin/schedules', label: 'Schedules' },
  { to: '/admin/investigations', label: 'Investigations' },
  { to: '/admin/complaints', label: 'Complaints' },
  { to: '/admin/reports', label: 'Reports' },
  { to: '/admin/audit', label: 'Audit Log' },
];

/**
 * Admin portal shell (Req 1.6 role-aware routing). A sidebar + content layout
 * for the desktop admin experience. Feature pages are filled in by their own
 * milestone tasks; this shell establishes the role-appropriate frame.
 */
export function AdminLayout() {
  return (
    <div className="flex min-h-screen flex-col">
      <AppHeader title="Admin Portal" />
      <div className="flex flex-1">
        <aside className="w-48 shrink-0 border-r bg-card p-3">
          <nav className="flex flex-col gap-1">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                data-testid={`nav-${item.to.split('/').pop()}`}
                className={({ isActive }) =>
                  cn(
                    'rounded-md px-3 py-2 text-sm font-medium',
                    isActive
                      ? 'bg-secondary text-secondary-foreground'
                      : 'text-muted-foreground hover:bg-secondary/60',
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
        </aside>
        <main className="flex-1 p-4">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
