import { NavLink, Outlet } from 'react-router-dom';
import { AppHeader } from '@/components/layout/AppHeader';
import { cn } from '@/lib/cn';

/** Bottom-nav tabs available to the delivery-boy worker shell. */
const TABS = [
  { to: '/worker/today', label: 'Today' },
  { to: '/worker/history', label: 'History' },
];

/**
 * Worker PWA shell (Req 1.6 role-aware routing). A compact, touch-first layout
 * with a top bar and a fixed bottom navigation suited to one-handed field use.
 */
export function WorkerLayout() {
  return (
    <div className="flex min-h-screen flex-col pb-16">
      <AppHeader title="Field App" />
      <main className="flex-1">
        <Outlet />
      </main>
      <nav className="fixed inset-x-0 bottom-0 z-10 flex border-t bg-card">
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            className={({ isActive }) =>
              cn(
                'flex-1 py-3 text-center text-sm font-medium',
                isActive
                  ? 'text-primary'
                  : 'text-muted-foreground hover:text-foreground',
              )
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
