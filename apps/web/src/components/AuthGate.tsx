import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Lock, ArrowRight, AlertCircle } from 'lucide-react';
import { api } from '../lib/api';

interface AuthGateProps {
  children: ReactNode;
}

export function AuthGate({ children }: AuthGateProps) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const authQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: api.getAuthStatus,
    retry: 1
  });

  if (authQuery.isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="flex items-center gap-3 text-secondary text-sm">
          <BookOpen className="w-5 h-5 animate-pulse" style={{ color: 'var(--accent-primary)' }} />
          <span>正在连接 ReadBook 服务...</span>
        </div>
      </div>
    );
  }

  if (authQuery.isError) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="surface-card rounded-2xl p-6 max-w-md w-full space-y-3">
          <div className="flex items-center gap-2 text-[color:var(--tone-warn)] font-semibold">
            <AlertCircle className="w-5 h-5" />
            <span>无法连接到后端服务</span>
          </div>
          <p className="text-sm text-secondary leading-relaxed">
            请确认 ReadBook 后端服务已在本地或容器中正常启动，然后刷新重试。
          </p>
          <button
            type="button"
            onClick={() => authQuery.refetch()}
            className="btn-primary w-full"
          >
            重新连接
          </button>
        </div>
      </div>
    );
  }

  if (authQuery.data && authQuery.data.passwordEnabled && !authQuery.data.authenticated) {
    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      setError(null);
      setSubmitting(true);
      try {
        await api.login(password);
        setPassword('');
        await queryClient.invalidateQueries({ queryKey: ['auth-status'] });
        await queryClient.invalidateQueries({ queryKey: ['settings'] });
      } catch (err) {
        setError(err instanceof Error ? err.message : '登录失败');
      } finally {
        setSubmitting(false);
      }
    };

    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="surface-card rounded-2xl p-8 max-w-sm w-full shadow-sm space-y-6">
          <div className="space-y-2 text-center">
            <div
              className="w-12 h-12 rounded-xl mx-auto flex items-center justify-center"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
            >
              <Lock className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold tracking-tight">ReadBook 意群阅读</h1>
            <p className="text-sm text-secondary">请输入访问密码以进入你的书房</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="unlock-password" className="block text-xs font-medium text-secondary">
                访问密码
              </label>
              <input
                id="unlock-password"
                type="password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入密码..."
                className="input-editorial"
              />
            </div>

            {error && (
              <div className="text-xs text-red-600 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !password.trim()}
              className="btn-primary w-full"
            >
              <span>{submitting ? '验证中...' : '解锁进入'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
