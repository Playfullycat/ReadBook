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
import { ttsPlayer } from '../lib/tts';
import { useThemeStore } from '../store/theme';
import { MobileInstallIconButton, SidebarInstallButton } from './InstallAppControl';

const NAV_ITEMS = [
  { to: '/', label: '书架', shortLabel: '书架', sub: 'Library', icon: BookOpen, end: true },
  { to: '/training', label: '每日训练', shortLabel: '训练', sub: 'Daily Chunk', icon: Flame },
  { to: '/studio', label: 'AI 创作', shortLabel: '创作', sub: 'Story Lab', icon: Sparkles },
  { to: '/phrasebook', label: '词组本', shortLabel: '词组', sub: 'Phrases', icon: BookmarkCheck },
  { to: '/backups', label: '备份恢复', shortLabel: '备份', sub: 'Backups', icon: DatabaseBackup },
  { to: '/settings', label: '系统设置', shortLabel: '设置', sub: 'Settings', icon: Settings }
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
    ttsPlayer.stop();
    try {
      await api.logout();
    } catch {
      void 0;
    } finally {
      await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
    }
  };

  return (
    <div className="min-h-dvh flex flex-col lg:flex-row">
      <header
        className="lg:hidden sticky top-0 z-30 border-b px-4 py-2.5 flex items-center justify-between gap-3 backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
          borderColor: 'var(--border-subtle)'
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <BookOpen className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-sm tracking-tight leading-tight">ReadBook</div>
            <div className="text-[10px] text-muted tracking-wide uppercase">Chunk Reading Lab</div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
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
                  className="min-w-8 min-h-8 flex items-center justify-center rounded-md cursor-pointer transition-colors"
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
              className="min-w-8 min-h-8 flex items-center justify-center rounded-lg hover:bg-black/5 cursor-pointer text-muted"
            >
              <LogOut className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      <aside
        className="hidden lg:flex lg:w-64 shrink-0 border-r flex-col justify-between lg:sticky lg:top-0 lg:h-dvh lg:overflow-y-auto"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)'
        }}
      >
        <div>
          <div className="px-5 py-5 flex items-center gap-3">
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

          <nav className="px-3 pb-6 flex flex-col gap-1">
            {NAV_ITEMS.map(({ to, label, sub, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                title={label}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors duration-150 min-w-0 cursor-pointer ${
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
                <Icon className="w-4 h-4 shrink-0" />
                <span className="whitespace-nowrap truncate">{label}</span>
                <span translate="no" className="ml-auto text-[11px] opacity-65">
                  {sub}
                </span>
              </NavLink>
            ))}
          </nav>
        </div>

        <div
          className="flex flex-col gap-3 p-4 border-t"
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
                style={{
                  color: healthQuery.data?.database.ready
                    ? 'var(--accent-primary)'
                    : 'var(--phrase-border)'
                }}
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
                aria-label="退出登录"
                className="min-w-8 min-h-8 flex items-center justify-center rounded-lg hover:bg-black/5 cursor-pointer text-muted hover:text-primary transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </aside>

      <main className="flex-1 min-w-0 pb-20 lg:pb-0">
        <div className="max-w-5xl mx-auto px-3.5 sm:px-6 lg:px-8 py-5 sm:py-8">
          <Outlet />
        </div>
      </main>

      <nav
        aria-label="主导航"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t grid grid-cols-6 backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-surface) 94%, transparent)',
          borderColor: 'var(--border-subtle)',
          paddingBottom: 'env(safe-area-inset-bottom, 0px)'
        }}
      >
        {NAV_ITEMS.map(({ to, label, shortLabel, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            aria-label={label}
            className={({ isActive }) =>
              `min-h-[54px] flex flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                isActive ? '' : 'text-muted hover:text-primary'
              }`
            }
            style={({ isActive }) =>
              isActive ? { color: 'var(--accent-primary)' } : undefined
            }
          >
            <Icon className="w-[18px] h-[18px] shrink-0" />
            <span className="whitespace-nowrap">{shortLabel}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
