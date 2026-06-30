import { useEffect, type ReactNode } from 'react';
import { useThemeStore } from '@/stores/theme.store';

/**
 * Applies the selected theme (Req 24.4) by toggling the `.dark` class on the
 * document root whenever the persisted theme mode changes. Wrapping the app in
 * this provider keeps the DOM in sync with the Zustand theme store without any
 * component needing to touch the document directly.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const mode = useThemeStore((state) => state.mode);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', mode === 'dark');
    root.style.colorScheme = mode;
  }, [mode]);

  return <>{children}</>;
}
