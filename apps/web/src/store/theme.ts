import { create } from 'zustand';
import type { ReaderTheme } from '@readbook/shared';

interface ThemeStore {
  theme: ReaderTheme;
  setTheme: (theme: ReaderTheme) => void;
}

function readInitialTheme(): ReaderTheme {
  try {
    const saved = localStorage.getItem('readbook_theme');
    if (saved === 'light' || saved === 'sepia' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  document.documentElement.setAttribute('data-theme', 'sepia');
  return 'sepia';
}

export const useThemeStore = create<ThemeStore>((set) => ({
  theme: readInitialTheme(),
  setTheme: (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('readbook_theme', theme);
    } catch {
      // Ignore storage errors
    }
    set({ theme });
  }
}));
