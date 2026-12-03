import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TrainingTrendPoint, WorkoutPlan } from '@readbook/shared';
import {
  Flame,
  Sparkles,
  Gauge,
  Scissors,
  CheckCircle2,
  Calendar,
  BookOpen,
  Clock,
  Loader2,
  AlertCircle,
  Trophy,
  ArrowRight
} from 'lucide-react';
import { api } from '../lib/api';
import { ChunkWorkoutModal } from '../components/ChunkWorkoutModal';

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

function TrendChart({ points }: { points: TrainingTrendPoint[] }) {
  if (points.length === 0) {
    return (
      <div
        className="rounded-xl p-8 text-center text-xs text-muted"
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        完成首次训练后，这里会自动绘制你的 WPM 视读速度与意群切分准确率成长曲线。
      </div>
    );
  }

  const width = 560;
  const height = 180;
  const padL = 36;
  const padR = 24;
  const padT = 18;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxWpm = Math.max(280, ...points.map((p) => p.wpm));
  const minWpm = 100;

  const xFor = (idx: number) =>
    points.length === 1 ? padL + plotW / 2 : padL + (idx / (points.length - 1)) * plotW;

  const yForWpm = (wpm: number) => {
    const ratio = Math.max(0, Math.min(1, (wpm - minWpm) / (maxWpm - minWpm)));
    return padT + plotH - ratio * plotH;
  };

  const yForAcc = (acc: number) => {
    const ratio = Math.max(0, Math.min(1, acc / 100));
    return padT + plotH - ratio * plotH;
  };

  const wpmLine = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(i)} ${yForWpm(p.wpm)}`).join(' ');
  const accLine = points
    .filter((p) => p.accuracy > 0)
    .map((p, i, arr) => {
      const origIdx = points.indexOf(p);
      return `${i === 0 || arr.length === 1 ? 'M' : 'L'} ${xFor(origIdx)} ${yForAcc(p.accuracy)}`;
    })
    .join(' ');

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-4 text-[11px] text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: 'var(--accent-primary)' }} />
          <span>视读速度 (WPM)</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: 'var(--phrase-border)' }} />
          <span>意群切分准确率 (%)</span>
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-44 rounded-xl"
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        {/* Horizontal grid lines */}
        {[0, 0.5, 1].map((t) => {
          const y = padT + plotH * (1 - t);
          const label = Math.round(minWpm + (maxWpm - minWpm) * t);
          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="var(--border-subtle)"
                strokeDasharray="3 3"
              />
              <text x={6} y={y + 4} fontSize="10" fill="var(--text-muted)">
                {label}
              </text>
            </g>
          );
        })}

        {/* Accuracy line */}
        {accLine && (
          <path
            d={accLine}
            fill="none"
            stroke="var(--phrase-border)"
            strokeWidth="2"
            strokeDasharray="4 3"
          />
        )}

        {/* WPM line */}
        {points.length > 1 && (
          <path
            d={wpmLine}
            fill="none"
            stroke="var(--accent-primary)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {/* Data points */}
        {points.map((p, i) => (
          <g key={i}>
            <circle cx={xFor(i)} cy={yForWpm(p.wpm)} r="4" fill="var(--accent-primary)">
              <title>{`${p.dateKey} · ${p.wpm} WPM`}</title>
            </circle>
            {p.accuracy > 0 && (
              <circle cx={xFor(i)} cy={yForAcc(p.accuracy)} r="3.5" fill="var(--phrase-border)">
                <title>{`${p.dateKey} · 切分匹配 ${p.accuracy}%`}</title>
              </circle>
            )}
            {(i === 0 || i === points.length - 1 || i % Math.ceil(points.length / 5) === 0) && (
              <text
                x={xFor(i)}
                y={height - 8}
                textAnchor="middle"
                fontSize="10"
                fill="var(--text-muted)"
              >
                {p.dateKey.slice(5)}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}

export function TrainingPage() {
  const queryClient = useQueryClient();
  const [activePlan, setActivePlan] = useState<WorkoutPlan | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const overviewQuery = useQuery({
    queryKey: ['training-overview'],
    queryFn: api.getTrainingOverview
  });

  const booksQuery = useQuery({
    queryKey: ['books'],
    queryFn: api.listBooks
  });

  const launchDailyMutation = useMutation({
    mutationFn: (useAiPassage: boolean) =>
      api.createDailyWorkoutPlan({ useAiPassage, durationMinutes: 3 }),
    onSuccess: (res) => {
      setLaunchError(null);
      setActivePlan(res.plan);
    },
    onError: (err) => {
      setLaunchError(err instanceof Error ? err.message : '启动每日训练失败');
    }
  });

  const launchBookWarmupMutation = useMutation({
    mutationFn: ({ bookId, chapterIndex }: { bookId: string; chapterIndex: number }) =>
      api.getPreReadingWorkout(bookId, chapterIndex, 3),
    onSuccess: (res) => {
      setLaunchError(null);
      setActivePlan(res.plan);
    },
    onError: (err) => {
      setLaunchError(err instanceof Error ? err.message : '启动章节热身失败');
    }
  });

  const ov = overviewQuery.data;
  const recentBooks = (booksQuery.data?.books ?? []).slice(0, 3);

  return (
    <div className="space-y-7 pb-12">
      {/* Header */}
      <header className="space-y-1.5">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">每日意群阅读训练中心</h1>
        <p className="text-sm text-secondary">
          每天 3–5 分钟，把「词组复习 + 手动切分 + 意群节奏视读（Chunk Pacer）」变成习惯，告别逐词回读。
        </p>
      </header>

      {/* Hero Daily Workout Launcher */}
      <section className="surface-card rounded-2xl p-6 sm:p-7 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold"
                style={{
                  backgroundColor: ov?.completedToday
                    ? 'var(--accent-soft)'
                    : 'rgba(217, 119, 6, 0.14)',
                  color: ov?.completedToday ? 'var(--accent-primary)' : 'var(--tone-warn)'
                }}
              >
                {ov?.completedToday ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>今日已完成打卡</span>
                  </>
                ) : (
                  <>
                    <Flame className="w-3.5 h-3.5" />
                    <span>今日待打卡 · {ov?.todayKey || ''}</span>
                  </>
                )}
              </span>

              {ov && ov.dueVocabCount > 0 && (
                <span
                  className="text-xs px-2.5 py-1 rounded-full font-medium"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                >
                  词组本待复习：{ov.dueVocabCount} 项（将自动融入今日训练）
                </span>
              )}
            </div>

            <h2 className="text-xl font-bold m-0">
              {ov?.completedToday
                ? '今天已经进入意群状态，要再来一组加练吗？'
                : '开始今天的 3 分钟意群阅读训练'}
            </h2>
            <p className="text-xs sm:text-sm text-secondary max-w-2xl m-0 leading-relaxed">
              流程：<strong>① 词组本 SM-2 闪卡回忆</strong> → <strong>② 长句手动划意群与误拆检测</strong> →{' '}
              <strong>③ 意群节奏器（Chunk Pacer）防回读视读</strong>。
            </p>
          </div>

          <div className="flex flex-col sm:flex-row md:flex-col gap-2.5 shrink-0">
            <button
              type="button"
              disabled={launchDailyMutation.isPending}
              onClick={() => launchDailyMutation.mutate(false)}
              className="btn-primary py-2.5 px-5"
            >
              {launchDailyMutation.isPending && launchDailyMutation.variables === false ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Flame className="w-4 h-4" />
              )}
              <span>开始今日快速训练</span>
            </button>

            <button
              type="button"
              disabled={launchDailyMutation.isPending}
              onClick={() => launchDailyMutation.mutate(true)}
              className="btn-secondary py-2.5 px-4"
            >
              {launchDailyMutation.isPending && launchDailyMutation.variables === true ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
              )}
              <span>AI 定制今日短文训练</span>
            </button>
          </div>
        </div>

        {launchError && (
          <div className="flex items-center justify-between gap-2 text-xs text-red-600 bg-red-500/10 border border-red-500/20 rounded-xl px-3.5 py-2.5">
            <div className="flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{launchError}</span>
            </div>
            <Link
              to="/settings"
              className="font-semibold underline shrink-0"
              style={{ color: 'var(--accent-primary)' }}
            >
              去设置 →
            </Link>
          </div>
        )}
      </section>

      {/* 4 Key Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="surface-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <Flame className="w-3.5 h-3.5" style={{ color: 'var(--phrase-border)' }} />
            <span>连续打卡</span>
          </div>
          <div className="text-2xl font-bold">
            {ov?.currentStreak ?? 0} <span className="text-sm font-normal text-muted">天</span>
          </div>
          <div className="text-[11px] text-muted">历史最长 {ov?.longestStreak ?? 0} 天</div>
        </div>

        <div className="surface-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <Gauge className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
            <span>平均视读速度</span>
          </div>
          <div className="text-2xl font-bold" style={{ color: 'var(--accent-primary)' }}>
            {ov?.avgWpm ? ov.avgWpm : '--'}{' '}
            <span className="text-sm font-normal text-muted">WPM</span>
          </div>
          <div className="text-[11px] text-muted">目标流畅区：220–280 WPM</div>
        </div>

        <div className="surface-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <Scissors className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
            <span>意群切分准确率</span>
          </div>
          <div className="text-2xl font-bold">
            {ov?.avgChunkAccuracy ? `${ov.avgChunkAccuracy}%` : '--'}
          </div>
          <div className="text-[11px] text-muted">保护词组完整性优先</div>
        </div>

        <div className="surface-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <Trophy className="w-3.5 h-3.5" style={{ color: 'var(--phrase-border)' }} />
            <span>累计完成训练</span>
          </div>
          <div className="text-2xl font-bold">
            {ov?.totalSessions ?? 0} <span className="text-sm font-normal text-muted">次</span>
          </div>
          <div className="text-[11px] text-muted">含每日训练与阅读前热身</div>
        </div>
      </div>

      {/* 30-Day Habit Calendar + Trend Chart */}
      <div className="grid lg:grid-cols-2 gap-6">
        <section className="surface-card rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
              <h2 className="text-base font-semibold m-0">近 30 天意群打卡日历</h2>
            </div>
            <span className="text-[11px] text-muted">深色代表已完成训练</span>
          </div>

          <div className="grid grid-cols-10 gap-2">
            {(ov?.recentDays ?? []).map((cell) => {
              const isToday = cell.dateKey === ov?.todayKey;
              return (
                <div
                  key={cell.dateKey}
                  title={
                    cell.completed
                      ? `${cell.dateKey}：完成 ${cell.sessions} 次 · 最高 ${cell.bestWpm} WPM · 切分 ${cell.avgAccuracy}%`
                      : `${cell.dateKey}：未打卡`
                  }
                  className="aspect-square rounded-lg flex flex-col items-center justify-center text-[10px] font-medium border transition-colors"
                  style={{
                    backgroundColor: cell.completed ? 'var(--accent-primary)' : 'var(--bg-canvas)',
                    color: cell.completed ? 'var(--accent-contrast)' : 'var(--text-muted)',
                    borderColor: isToday ? 'var(--phrase-border)' : 'var(--border-subtle)',
                    borderWidth: isToday ? '2px' : '1px'
                  }}
                >
                  <span>{cell.dateKey.slice(8)}</span>
                </div>
              );
            })}
          </div>
        </section>

        <section className="surface-card rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
              <h2 className="text-base font-semibold m-0">WPM 与切分准确率趋势</h2>
            </div>
            <span className="text-[11px] text-muted">最近 14 次训练</span>
          </div>

          <TrendChart points={ov?.trend ?? []} />
        </section>
      </div>

      {/* Book Pre-Reading Quick Launchers */}
      {recentBooks.length > 0 && (
        <section className="surface-card rounded-2xl p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
              <h2 className="text-base font-semibold m-0">为在读书籍做阅读前热身</h2>
            </div>
            <Link to="/" className="text-xs no-underline hover:underline" style={{ color: 'var(--accent-primary)' }}>
              查看全部书架 →
            </Link>
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            {recentBooks.map((book) => (
              <div
                key={book.id}
                className="rounded-xl p-3.5 border flex flex-col justify-between gap-3"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <div className="space-y-0.5">
                  <div className="text-sm font-semibold line-clamp-1">{book.title}</div>
                  <div className="text-[11px] text-muted">
                    当前进度：第 {book.lastChapterIndex + 1} / {book.totalChapters} 章
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={launchBookWarmupMutation.isPending}
                    onClick={() =>
                      launchBookWarmupMutation.mutate({
                        bookId: book.id,
                        chapterIndex: book.lastChapterIndex
                      })
                    }
                    className="btn-secondary py-1 px-2.5 text-xs"
                  >
                    <Flame className="w-3.5 h-3.5" style={{ color: 'var(--phrase-border)' }} />
                    <span>3 分钟热身</span>
                  </button>
                  <Link
                    to={`/read/${book.id}/${book.lastChapterIndex}`}
                    className="inline-flex items-center gap-0.5 text-xs no-underline hover:underline"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    <span>去阅读</span>
                    <ArrowRight className="w-3 h-3" />
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Recent Session History */}
      <section className="surface-card rounded-2xl p-5 space-y-3.5">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
          <h2 className="text-base font-semibold m-0">近期训练记录</h2>
        </div>

        {!ov || ov.recentSessions.length === 0 ? (
          <div className="text-xs text-muted py-4">暂无训练记录，点击上方按钮完成第一次意群打卡吧！</div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {ov.recentSessions.map((sess) => (
              <div
                key={sess.id}
                className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0"
                    style={
                      sess.type === 'daily'
                        ? {
                            backgroundColor: 'var(--accent-soft)',
                            color: 'var(--accent-primary)'
                          }
                        : {
                            backgroundColor: 'var(--phrase-bg)',
                            color: 'var(--phrase-border)'
                          }
                    }
                  >
                    {sess.type === 'daily' ? '每日训练' : '读前热身'}
                  </span>
                  <span className="font-medium truncate">
                    {sess.bookTitle
                      ? `《${sess.bookTitle}》${sess.chapterTitle ? ` · ${sess.chapterTitle}` : ''}`
                      : `每日综合意群训练 · ${sess.dateKey}`}
                  </span>
                </div>

                <div className="flex items-center gap-3 text-muted shrink-0">
                  <span>{sess.wpmScore} WPM</span>
                  <span>切分 {sess.chunkAccuracy > 0 ? `${Math.round(sess.chunkAccuracy)}%` : '--'}</span>
                  <span>词组 {sess.phrasesReviewed}</span>
                  <span>{formatDuration(sess.durationSec)}</span>
                  <span className="hidden sm:inline">{sess.dateKey}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Active Workout Modal */}
      {activePlan && (
        <ChunkWorkoutModal
          plan={activePlan}
          onClose={() => setActivePlan(null)}
          onCompleted={() => {
            queryClient.invalidateQueries({ queryKey: ['training-overview'] });
            queryClient.invalidateQueries({ queryKey: ['vocab'] });
          }}
        />
      )}
    </div>
  );
}
