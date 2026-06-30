import { NavLink, Outlet } from 'react-router-dom';
import { AppHeader } from '@/components/layout/AppHeader';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/cn';

/** Bottom-nav tabs per worker role. */
const TABS_BY_ROLE: Record<string, { to: string; label: string }[]> = {
  DELIVERY_BOY: [
    { to: '/worker/today', label: 'Today' },
    { to: '/worker/history', label: 'History' },
  ],
  TAGGER: [
    { to: '/worker/tagging', label: 'Tagging' },
    { to: '/worker/wash', label: 'Wash' },
  ],
  PACKER: [{ to: '/worker/wash', label: 'Wash' }],
};

/** Fallback tabs for any worker role without an explicit mapping. */
const DEFAULT_TABS = [{ to: '/worker/today', label: 'Today' }];

/**
 * Worker PWA shell (Req 1.6 role-aware routing). A compact, touch-first layout
 * with a top bar and a fixed bottom navigation suited to one-handed field/plant
 * use; the bottom-nav tabs are tailored to the signed-in worker role.
 */
export function WorkerLayout() {
  const { user } = useAuth();
  const tabs = (user && TABS_BY_ROLE[user.role]) ?? DEFAULT_TABS;
  return (
    <div className="flex min-h-screen flex-col pb-16">
      <AppHeader title="Field App" />
      <main className="flex-1">
        <Outlet />
      </main>
      <nav className="fixed inset-x-0 bottom-0 z-10 flex border-t bg-card">
        {tabs.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            data-testid={`worker-nav-${tab.to.split('/').pop()}`}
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
