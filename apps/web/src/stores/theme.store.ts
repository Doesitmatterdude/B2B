import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** The user-selectable theme modes (Req 24.4). */
export type ThemeMode = 'light' | 'dark';

interface ThemeState {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  toggle: () => void;
}

/** Detect the OS-level color-scheme preference as the initial default. */
function preferredMode(): ThemeMode {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

/**
 * Persisted dark-mode preference (Req 24.4). The selected mode is saved to
 * localStorage so the worker's choice survives reloads; `theme-provider`
 * subscribes to this store and applies the `.dark` class to <html>.
 */
export const useThemeStore = create<ThemeState>()(
  persist(
    (set) => ({
      mode: preferredMode(),
      setMode: (mode) => set({ mode }),
      toggle: () =>
        set((state) => ({ mode: state.mode === 'dark' ? 'light' : 'dark' })),
    }),
    { name: 'bls-theme' },
  ),
);
