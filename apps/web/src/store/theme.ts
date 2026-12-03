import { create } from 'zustand';
import type { ReaderTheme } from '@readbook/shared';

interface ThemeStore {
  theme: ReaderTheme;
  setTheme: (theme: ReaderTheme) => void;
}

const THEME_WINDOW_COLORS: Record<ReaderTheme, string> = {
  light: '#f8faf9',
  sepia: '#f6f1e7',
  dark: '#121619'
};

function applyDocumentTheme(theme: ReaderTheme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', THEME_WINDOW_COLORS[theme]);
  }
}

function readInitialTheme(): ReaderTheme {
  try {
    const saved = localStorage.getItem('readbook_theme');
    if (saved === 'light' || saved === 'sepia' || saved === 'dark') {
      applyDocumentTheme(saved);
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  applyDocumentTheme('sepia');
  return 'sepia';
}

export const useThemeStore = create<ThemeStore>((set) => ({
  theme: readInitialTheme(),
  setTheme: (theme) => {
    applyDocumentTheme(theme);
    try {
      localStorage.setItem('readbook_theme', theme);
    } catch {
      // Ignore storage errors
    }
    set({ theme });
  }
}));
