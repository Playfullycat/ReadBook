import { NavLink, Outlet } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Flame,
  Sparkles,
  BookmarkCheck,
  DatabaseBackup,
  Settings,
  Sun,
  BookMarked,
  Moon,
  LogOut,
  CheckCircle2
} from 'lucide-react';
import type { ReaderTheme } from '@readbook/shared';
import { api } from '../lib/api';
import { useThemeStore } from '../store/theme';
import { MobileInstallIconButton, SidebarInstallButton } from './InstallAppControl';

const NAV_ITEMS = [
  { to: '/', label: '书架', sub: 'Library', icon: BookOpen, end: true },
  { to: '/training', label: '每日训练', sub: 'Daily Chunk', icon: Flame },
  { to: '/studio', label: 'AI 创作', sub: 'Story Lab', icon: Sparkles },
  { to: '/phrasebook', label: '词组本', sub: 'Phrases', icon: BookmarkCheck },
  { to: '/backups', label: '备份恢复', sub: 'Backups', icon: DatabaseBackup },
  { to: '/settings', label: '系统设置', sub: 'Settings', icon: Settings }
];

const THEME_OPTIONS: Array<{ id: ReaderTheme; label: string; icon: typeof Sun }> = [
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'sepia', label: '护眼', icon: BookMarked },
  { id: 'dark', label: '暗黑', icon: Moon }
];

export function AppLayout() {
  const { theme, setTheme: setThemeLocal } = useThemeStore();
  const queryClient = useQueryClient();

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: api.getSettings,
    staleTime: 60_000
  });

  // Persist the theme to server reader settings too; otherwise the reader/settings
  // pages re-apply the old server-side theme on next load.
  const setTheme = (next: ReaderTheme) => {
    setThemeLocal(next);
    const reader = settingsQuery.data?.reader;
    if (reader && reader.theme !== next) {
      api
        .updateReaderSettings({ ...reader, theme: next })
        .then(() => queryClient.invalidateQueries({ queryKey: ['settings'] }))
        .catch(() => undefined);
    }
  };

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: api.getHealth,
    refetchInterval: 60000
  });

  const authQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: api.getAuthStatus
  });

  const handleLogout = async () => {
    await api.logout();
    await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
  };

  return (
    <div className="min-h-screen flex flex-col md:flex-row">
      {/* Desktop Sidebar */}
      <aside
        className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r flex flex-col justify-between md:sticky md:top-0 md:h-screen md:overflow-y-auto"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)'
        }}
      >
        <div>
          {/* Brand Header */}
          <div className="px-4 md:px-5 py-3 md:py-5 flex items-center justify-between md:justify-start gap-3">
            <div className="flex items-center gap-3">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
              >
                <BookOpen className="w-5 h-5" />
              </div>
              <div>
                <div className="font-bold text-base tracking-tight leading-tight">ReadBook</div>
                <div className="text-[11px] text-muted tracking-wide uppercase">
                  Chunk Reading Lab
                </div>
              </div>
            </div>

            {/* Mobile: compact install + theme switcher + logout (sidebar footer is hidden on small screens) */}
            <div className="flex md:hidden items-center gap-1">
              <MobileInstallIconButton />
              <div
                className="flex items-center gap-0.5 p-0.5 rounded-lg"
                style={{ backgroundColor: 'var(--bg-subtle)' }}
              >
                {THEME_OPTIONS.map(({ id, label, icon: Icon }) => {
                  const active = theme === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setTheme(id)}
                      title={label}
                      aria-label={`切换到${label}主题`}
                      className="p-1.5 rounded-md cursor-pointer transition-colors"
                      style={
                        active
                          ? { backgroundColor: 'var(--bg-surface)', color: 'var(--accent-primary)' }
                          : { color: 'var(--text-muted)' }
                      }
                    >
                      <Icon className="w-4 h-4" />
                    </button>
                  );
                })}
              </div>
              {authQuery.data?.passwordEnabled && (
                <button
                  type="button"
                  onClick={handleLogout}
                  title="退出登录"
                  aria-label="退出登录"
                  className="p-2 rounded-lg hover:bg-black/5 cursor-pointer text-muted"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Navigation: 6-column icon tabs on mobile, vertical list on desktop */}
          <nav className="px-2 md:px-3 pb-2 md:pb-6 grid grid-cols-6 md:flex md:flex-col gap-0.5 md:gap-1">
            {NAV_ITEMS.map(({ to, label, sub, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                title={label}
                className={({ isActive }) =>
                  `flex flex-col md:flex-row items-center gap-0.5 md:gap-3 px-1 md:px-3 py-1.5 md:py-2.5 rounded-xl text-[10px] md:text-sm font-medium transition-colors duration-150 min-w-0 cursor-pointer ${
                    isActive ? '' : 'text-secondary hover:bg-black/5'
                  }`
                }
                style={({ isActive }) =>
                  isActive
                    ? {
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent-primary)'
                      }
                    : undefined
                }
              >
                <Icon className="w-[18px] h-[18px] md:w-4 md:h-4 shrink-0" />
                <span className="whitespace-nowrap max-w-full truncate">{label}</span>
                <span className="hidden md:inline ml-auto text-[11px] opacity-65">{sub}</span>
              </NavLink>
            ))}
          </nav>
        </div>

        {/* Sidebar Footer: Desktop App Install, Theme & SQLite Status */}
        <div
          className="hidden md:flex flex-col gap-3 p-4 border-t"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <SidebarInstallButton />

          <div
            className="grid grid-cols-3 gap-1 p-1 rounded-xl"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            {THEME_OPTIONS.map(({ id, label, icon: Icon }) => {
              const active = theme === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTheme(id)}
                  className="flex items-center justify-center gap-1 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors duration-150"
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)',
                          boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                        }
                      : { color: 'var(--text-muted)' }
                  }
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between text-xs text-muted px-1">
            <div className="flex items-center gap-1.5">
              <CheckCircle2
                className="w-3.5 h-3.5"
                style={{ color: healthQuery.data?.database.ready ? 'var(--accent-primary)' : 'var(--phrase-border)' }}
              />
              <span>
                SQLite {healthQuery.data?.database.journalMode?.toUpperCase() || '...'} · v
                {healthQuery.data?.database.schemaVersion ?? '-'}
              </span>
            </div>
            {authQuery.data?.passwordEnabled && (
              <button
                type="button"
                onClick={handleLogout}
                title="退出登录"
                className="p-1 rounded hover:bg-black/5 cursor-pointer text-muted hover:text-primary transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
