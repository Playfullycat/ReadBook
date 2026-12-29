import { create } from 'zustand';
import type { ReaderTheme } from '@readbook/shared';

interface ThemeStore {
  theme: ReaderTheme;
  setTheme: (theme: ReaderTheme) => void;
}

const THEME_WINDOW_COLORS: Record<ReaderTheme, string> = {
  light: '#f8f9fa',
  sepia: '#faf7f0',
  dark: '#141311'
};

function applyDocumentTheme(theme: ReaderTheme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', THEME_WINDOW_COLORS[theme]);
  }
  const appleStatusMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (appleStatusMeta) {
    appleStatusMeta.setAttribute('content', theme === 'dark' ? 'black-translucent' : 'default');
  }
}

function readInitialTheme(): ReaderTheme {
  try {
    const saved = localStorage.getItem('readbook_theme');
    if (saved === 'light' || saved === 'sepia' || saved === 'dark') {
      applyDocumentTheme(saved);
      return saved;
    }
  } catch {}
  applyDocumentTheme('sepia');
  return 'sepia';
}

export const useThemeStore = create<ThemeStore>((set) => ({
  theme: readInitialTheme(),
  setTheme: (theme) => {
    applyDocumentTheme(theme);
    try {
      localStorage.setItem('readbook_theme', theme);
    } catch {}
    set({ theme });
  }
}));
