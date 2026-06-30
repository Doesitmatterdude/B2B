import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { useOnlineStatus } from '@/hooks/use-online-status';
import { cn } from '@/lib/cn';
import { useThemeStore } from '@/stores/theme.store';

/**
 * App top bar shared by the admin and worker shells: shows the section title,
 * a live online/offline indicator, a dark-mode toggle (Req 24.4) and logout.
 */
export function AppHeader({ title }: { title: string }) {
  const online = useOnlineStatus();
  const { logout, user } = useAuth();
  const mode = useThemeStore((s) => s.mode);
  const toggleTheme = useThemeStore((s) => s.toggle);

  return (
    <header className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-card px-4 py-3">
      <div className="flex flex-col">
        <span className="text-sm font-semibold">{title}</span>
        {user ? (
          <span className="text-xs text-muted-foreground">{user.role}</span>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <span
          className={cn(
            'rounded-full px-2 py-0.5 text-xs font-medium',
            online
              ? 'bg-secondary text-secondary-foreground'
              : 'bg-destructive text-destructive-foreground',
          )}
          aria-live="polite"
          data-testid="online-indicator"
          data-online={online ? 'true' : 'false'}
        >
          {online ? 'Online' : 'Offline'}
        </span>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Toggle dark mode"
          data-testid="theme-toggle"
          onClick={toggleTheme}
        >
          {mode === 'dark' ? '☀' : '☾'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          data-testid="logout-button"
          onClick={() => void logout()}
        >
          Logout
        </Button>
      </div>
    </header>
  );
}
