import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { joinTokens, type PreprocessMode, type SentenceRecord } from '@readbook/shared';
import {
  X,
  Volume2,
  Square,
  Sparkles,
  Loader2,
  BookmarkPlus,
  BookmarkCheck,
  Scissors,
  AlertCircle,
  RefreshCw,
  Layers
} from 'lucide-react';
import { api } from '../lib/api';
import { useTtsState } from '../lib/tts';

export type SyntaxRoleGroup = 'core' | 'modifier' | 'clause' | 'neutral';

const SYNTAX_PALETTE: Record<SyntaxRoleGroup, { bg: string; badge: string; badgeText: string }> = {
  core: {
    bg: 'var(--syntax-core-bg)',
    badge: 'var(--syntax-core-badge)',
    badgeText: 'var(--syntax-core-badge-text)'
  },
  modifier: {
    bg: 'var(--syntax-mod-bg)',
    badge: 'var(--syntax-mod-badge)',
    badgeText: 'var(--syntax-mod-badge-text)'
  },
  clause: {
    bg: 'var(--syntax-clause-bg)',
    badge: 'var(--syntax-clause-badge)',
    badgeText: 'var(--syntax-clause-badge-text)'
  },
  neutral: {
    bg: 'var(--syntax-neutral-bg)',
    badge: 'var(--syntax-neutral-badge)',
    badgeText: 'var(--syntax-neutral-badge-text)'
  }
};

const LEVEL_LABELS: Record<PreprocessMode, string> = {
  none: '未分析',
  light: '轻量',
  standard: '标准',
  deep: '深度'
};

const SYNTAX_LEGEND: Array<{ group: SyntaxRoleGroup; label: string }> = [
  { group: 'core', label: '主干' },
  { group: 'modifier', label: '介词/状语' },
  { group: 'clause', label: '从句/修饰' }
];

export function classifyChunkRole(role?: string): SyntaxRoleGroup {
  if (!role || !role.trim()) return 'neutral';
  if (/定语|从句|不定式|分词|补语|同位|插入|clause|infinitive|participle|complement/i.test(role)) {
    return 'clause';
  }
  if (/主干|主句|主语|谓语|宾语|主谓|表语|core|main|subject|verb|object/i.test(role)) {
    return 'core';
  }
  if (/介词|状语|时间|地点|方式|目的|原因|伴随|prep|adverb|modifier/i.test(role)) {
    return 'modifier';
  }
  return 'neutral';
}

interface SentenceDrawerProps {
  sentence: SentenceRecord;
  bookId: string;
  chapterId: string;
  onSpeak: (text: string, id?: string) => void;
  onClose: () => void;
  onEnterManualChunking: (sentenceId: string) => void;
  onSentenceAnalyzed: () => void;
}

export function SentenceDrawer({
  sentence,
  bookId,
  chapterId,
  onSpeak,
  onClose,
  onEnterManualChunking,
  onSentenceAnalyzed
}: SentenceDrawerProps) {
  const queryClient = useQueryClient();
  const ttsState = useTtsState();
  const [savedSet, setSavedSet] = useState<Set<string>>(new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [metaText, setMetaText] = useState<string | null>(null);
  const [syntaxColorMode, setSyntaxColorMode] = useState(true);
  const [activeChunkIdx, setActiveChunkIdx] = useState<number | null>(null);
  const [hoveredChunkIdx, setHoveredChunkIdx] = useState<number | null>(null);
  const chunkRowRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const analyzeMutation = useMutation({
    mutationFn: (params: { mode: 'standard' | 'deep'; force?: boolean }) =>
      api.analyzeSentence(sentence.id, params),
    onSuccess: (res) => {
      setErrorMsg(null);
      setMetaText(
        res.cached
          ? `本地缓存命中 · ${res.latencyMs}ms`
          : `深度解析已保存 · ${res.latencyMs}ms`
      );
      onSentenceAnalyzed();
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : '分析失败');
    }
  });

  const saveVocabMutation = useMutation({
    mutationFn: api.createVocabItem,
    onSuccess: (res) => {
      setSavedSet((prev) => new Set(prev).add(res.item.text.toLowerCase()));
      queryClient.invalidateQueries({ queryKey: ['vocab'] });
    }
  });

  const activeChunks =
    sentence.activeChunkSource === 'user' && sentence.userChunks
      ? sentence.userChunks
      : sentence.aiChunks;

  const grammarPoints = useMemo(() => {
    if (!sentence.grammar) return [];
    const skeleton = sentence.grammar.skeleton.trim();
    const seen = new Set<string>(skeleton ? [skeleton] : []);
    const unique: string[] = [];
    for (const raw of sentence.grammar.points) {
      const clean = raw.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      unique.push(clean);
    }
    return unique;
  }, [sentence.grammar]);

  useEffect(() => {
    setActiveChunkIdx(null);
    setHoveredChunkIdx(null);
    setErrorMsg(null);
    setMetaText(null);
    chunkRowRefs.current.clear();
  }, [sentence.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const highlightedChunkIdx = hoveredChunkIdx ?? activeChunkIdx;
  const hasChunks = Boolean(activeChunks && activeChunks.length > 0);
  const sentenceSpeakId = `sent:${sentence.id}`;
  const isThisSentenceActive =
    ttsState.activeId === sentenceSpeakId ||
    ttsState.activeText === sentence.text.replace(/\s+/g, ' ').trim();
  const isPlayingThis = ttsState.status === 'playing' && isThisSentenceActive;
  const isLoadingThis = ttsState.status === 'loading' && isThisSentenceActive;

  const handleSelectChunk = (idx: number) => {
    const next = activeChunkIdx === idx ? null : idx;
    setActiveChunkIdx(next);
    if (next !== null) {
      chunkRowRefs.current.get(next)?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest'
      });
    }
  };

  const triggerDeepAnalysis = () => {
    analyzeMutation.mutate({
      mode: 'deep',
      force: sentence.analyzedLevel === 'deep'
    });
  };

  return (
    <div
      className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px] flex justify-end"
      onClick={onClose}
    >
      <aside
        className="w-full sm:w-[496px] max-w-full h-full border-l flex flex-col shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <header
          className="px-5 py-3.5 border-b flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-bold text-sm truncate">整句意群与语法解析</span>
            <span
              className="text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent-primary)'
              }}
            >
              {LEVEL_LABELS[sentence.analyzedLevel]}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onSpeak(sentence.text, sentenceSpeakId)}
              title={isPlayingThis ? '停止朗读' : '朗读全句'}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium text-secondary hover:text-primary cursor-pointer transition-colors"
              style={{
                borderColor: isPlayingThis ? 'var(--accent-primary)' : 'var(--border-subtle)',
                backgroundColor: isPlayingThis ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                color: isPlayingThis ? 'var(--accent-primary)' : undefined
              }}
            >
              {isLoadingThis ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : isPlayingThis ? (
                <Square className="w-3 h-3 fill-current" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
              <span>{isPlayingThis ? '停止' : '朗读'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onEnterManualChunking(sentence.id);
              }}
              title="手动划分意群"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium text-secondary hover:text-primary cursor-pointer transition-colors"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-canvas)'
              }}
            >
              <Scissors className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">切分</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭解析抽屉"
              className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <section
            className="rounded-2xl border overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)'
            }}
          >
            <div className="p-4 space-y-3">
              {hasChunks && (
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {syntaxColorMode ? (
                      SYNTAX_LEGEND.map(({ group, label }) => (
                        <span
                          key={group}
                          className="inline-flex items-center gap-1 text-[11px] text-muted"
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: SYNTAX_PALETTE[group].badge }}
                          />
                          <span>{label}</span>
                        </span>
                      ))
                    ) : (
                      <span className="text-[11px] font-semibold text-muted uppercase tracking-wider">
                        原句文本
                      </span>
                    )}
                  </div>

                  <div
                    className="inline-flex p-0.5 rounded-lg border text-[11px] font-medium"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-subtle)'
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setSyntaxColorMode(true)}
                      className="px-2 py-0.5 rounded-md cursor-pointer transition-colors"
                      style={
                        syntaxColorMode
                          ? {
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--accent-primary)',
                              boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                            }
                          : { color: 'var(--text-secondary)' }
                      }
                    >
                      语法着色
                    </button>
                    <button
                      type="button"
                      onClick={() => setSyntaxColorMode(false)}
                      className="px-2 py-0.5 rounded-md cursor-pointer transition-colors"
                      style={
                        !syntaxColorMode
                          ? {
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--accent-primary)',
                              boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                            }
                          : { color: 'var(--text-secondary)' }
                      }
                    >
                      纯文本
                    </button>
                  </div>
                </div>
              )}

              {syntaxColorMode && activeChunks && activeChunks.length > 0 ? (
                <p className="font-reading-serif text-[16.5px] leading-[2.35] m-0">
                  {activeChunks.map((chunk, idx) => {
                    const group = classifyChunkRole(chunk.role);
                    const palette = SYNTAX_PALETTE[group];
                    const chunkText = joinTokens(sentence.tokens.slice(chunk.start, chunk.end + 1));
                    const isHighlighted = highlightedChunkIdx === idx;
                    return (
                      <span key={idx}>
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={() => handleSelectChunk(idx)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleSelectChunk(idx);
                            }
                          }}
                          onMouseEnter={() => setHoveredChunkIdx(idx)}
                          onMouseLeave={() => setHoveredChunkIdx((cur) => (cur === idx ? null : cur))}
                          className="syntax-chunk-inline cursor-pointer mr-1.5"
                          style={{
                            backgroundColor: palette.bg,
                            boxShadow: isHighlighted ? `0 0 0 2px ${palette.badge}` : undefined,
                            filter: isHighlighted ? 'brightness(1.06)' : undefined
                          }}
                          title={
                            chunk.gloss
                              ? `${chunk.role ? `${chunk.role} · ` : ''}${chunk.gloss}`
                              : chunk.role
                          }
                        >
                          {chunk.role && (
                            <span
                              className="inline-flex items-center px-1.5 py-0.5 mr-1.5 rounded text-[11px] font-sans font-bold align-baseline leading-none select-none"
                              style={{
                                backgroundColor: palette.badge,
                                color: palette.badgeText
                              }}
                            >
                              {chunk.role}
                            </span>
                          )}
                          <span>{chunkText}</span>
                        </span>
                        {idx < activeChunks.length - 1 ? ' ' : ''}
                      </span>
                    );
                  })}
                </p>
              ) : (
                <p className="font-reading-serif text-[16.5px] leading-relaxed m-0">
                  {sentence.text}
                </p>
              )}
            </div>

            {sentence.translation && (
              <div
                className="px-4 py-3 border-t space-y-1"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-subtle)'
                }}
              >
                <div className="text-[10px] font-semibold text-muted uppercase tracking-wider">
                  自然意译
                </div>
                <p className="text-[13.5px] leading-relaxed text-primary m-0">
                  {sentence.translation}
                </p>
              </div>
            )}
          </section>

          {errorMsg && (
            <div className="text-xs text-red-600 bg-red-500/10 border border-red-500/20 rounded-xl p-3 space-y-1">
              <div className="flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
              {errorMsg.includes('系统设置') && (
                <Link
                  to="/settings"
                  className="inline-block underline font-semibold"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  去系统设置配置
                </Link>
              )}
            </div>
          )}

          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-muted uppercase tracking-wider m-0 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                <span>语法主干与长难句拆解</span>
              </h3>
              {sentence.grammar && (
                <button
                  type="button"
                  disabled={analyzeMutation.isPending}
                  onClick={triggerDeepAnalysis}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-muted hover:text-primary cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${analyzeMutation.isPending ? 'animate-spin' : ''}`}
                  />
                  <span>重新精讲</span>
                </button>
              )}
            </div>

            {sentence.grammar ? (
              <div
                className="rounded-2xl border overflow-hidden"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <div
                  className="px-4 py-3 border-l-[3px] space-y-1"
                  style={{
                    borderLeftColor: 'var(--syntax-core-badge)',
                    backgroundColor: 'var(--syntax-core-bg)'
                  }}
                >
                  <div
                    className="text-[10px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--syntax-core-badge)' }}
                  >
                    核心主干
                  </div>
                  <div className="font-reading-serif text-[14px] font-semibold leading-snug text-primary">
                    {sentence.grammar.skeleton}
                  </div>
                </div>

                {grammarPoints.length > 0 && (
                  <ol
                    className="m-0 list-none px-4 py-3.5 space-y-2.5 border-t"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    {grammarPoints.map((pt, i) => (
                      <li
                        key={i}
                        className="flex items-start gap-2.5 text-[13px] leading-[1.68] text-primary"
                      >
                        <span
                          className="w-4.5 h-4.5 rounded-full text-[10px] font-bold inline-flex items-center justify-center shrink-0 mt-0.5"
                          style={{
                            backgroundColor: 'var(--accent-soft)',
                            color: 'var(--accent-primary)'
                          }}
                        >
                          {i + 1}
                        </span>
                        <span className="min-w-0 flex-1">{pt}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ) : (
              <div
                className="rounded-2xl border border-dashed px-4 py-3.5 flex items-center justify-between gap-3"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--bg-canvas)'
                }}
              >
                <div className="text-xs text-secondary leading-relaxed">
                  暂无深度语法拆解，可单句精讲主干、修饰从句与时态用法。
                </div>
                <button
                  type="button"
                  disabled={analyzeMutation.isPending}
                  onClick={triggerDeepAnalysis}
                  className="btn-secondary py-1.5 px-3 text-xs shrink-0"
                >
                  {analyzeMutation.isPending ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                  )}
                  <span>深度拆解</span>
                </button>
              </div>
            )}
          </section>

          {activeChunks && activeChunks.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-muted uppercase tracking-wider m-0">
                  意群逐块顺译（{sentence.activeChunkSource === 'user' ? '我的切分' : 'AI 切分'} ·{' '}
                  {activeChunks.length}）
                </h3>
                <span className="text-[11px] text-muted">点击联动上方色块</span>
              </div>

              <div
                className="rounded-2xl border divide-y overflow-hidden"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                {activeChunks.map((chunk, idx) => {
                  const text = joinTokens(sentence.tokens.slice(chunk.start, chunk.end + 1));
                  const isSaved = savedSet.has(text.toLowerCase());
                  const palette = SYNTAX_PALETTE[classifyChunkRole(chunk.role)];
                  const isHighlighted = highlightedChunkIdx === idx;
                  return (
                    <div
                      key={idx}
                      ref={(el) => {
                        if (el) chunkRowRefs.current.set(idx, el);
                        else chunkRowRefs.current.delete(idx);
                      }}
                      onClick={() => setActiveChunkIdx((prev) => (prev === idx ? null : idx))}
                      onMouseEnter={() => setHoveredChunkIdx(idx)}
                      onMouseLeave={() => setHoveredChunkIdx((cur) => (cur === idx ? null : cur))}
                      className="px-3.5 py-2.5 flex items-start justify-between gap-2.5 transition-colors cursor-pointer border-l-[3px]"
                      style={{
                        borderTopColor: idx === 0 ? undefined : 'var(--border-subtle)',
                        borderLeftColor: palette.badge,
                        backgroundColor: isHighlighted ? palette.bg : 'transparent'
                      }}
                    >
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex items-baseline gap-1.5 flex-wrap">
                          {chunk.role && (
                            <span
                              className="px-1.5 py-0.5 rounded text-[10px] font-bold leading-none shrink-0"
                              style={{
                                backgroundColor: palette.badge,
                                color: palette.badgeText
                              }}
                            >
                              {chunk.role}
                            </span>
                          )}
                          <span className="font-reading-serif text-[13.5px] font-medium text-primary break-words">
                            {text}
                          </span>
                        </div>
                        {chunk.gloss && (
                          <div className="text-xs text-secondary leading-snug">{chunk.gloss}</div>
                        )}
                      </div>

                      <div
                        className="flex items-center gap-0.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => onSpeak(text)}
                          title="朗读意群"
                          className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isSaved || saveVocabMutation.isPending}
                          onClick={() =>
                            saveVocabMutation.mutate({
                              text,
                              lemma: text.toLowerCase(),
                              kind: 'chunk',
                              meaning: chunk.gloss || sentence.translation || text,
                              phonetic: '',
                              note: chunk.role ? `意群角色：${chunk.role}` : '',
                              contextSentence: sentence.text,
                              bookId,
                              chapterId
                            })
                          }
                          title="收藏整块意群"
                          className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
                        >
                          {isSaved ? (
                            <BookmarkCheck
                              className="w-3.5 h-3.5"
                              style={{ color: 'var(--accent-primary)' }}
                            />
                          ) : (
                            <BookmarkPlus className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {sentence.phrases && sentence.phrases.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-muted uppercase tracking-wider m-0">
                本句核心词组 / 固定搭配（{sentence.phrases.length}）
              </h3>
              <div
                className="rounded-2xl border divide-y overflow-hidden"
                style={{
                  backgroundColor: 'var(--phrase-bg)',
                  borderColor: 'var(--phrase-border)'
                }}
              >
                {sentence.phrases.map((ph, idx) => {
                  const isSaved = savedSet.has(ph.text.toLowerCase());
                  return (
                    <div
                      key={idx}
                      className="px-3.5 py-2.5 flex items-start justify-between gap-3"
                      style={{
                        borderTopColor: idx === 0 ? undefined : 'var(--phrase-border)'
                      }}
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-reading-serif text-sm font-bold">{ph.text}</span>
                          <span className="text-[10px] opacity-80 px-1.5 py-0.5 rounded bg-black/5">
                            {ph.type}
                          </span>
                        </div>
                        <div className="text-xs font-medium">{ph.meaning}</div>
                        {ph.note && <div className="text-[11px] opacity-80">{ph.note}</div>}
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onSpeak(ph.text)}
                          title="朗读词组"
                          className="p-1.5 rounded-lg hover:bg-black/10 cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isSaved || saveVocabMutation.isPending}
                          onClick={() =>
                            saveVocabMutation.mutate({
                              text: ph.text,
                              lemma: ph.lemma,
                              kind: 'phrase',
                              meaning: ph.meaning,
                              phonetic: '',
                              note: ph.note ?? '',
                              contextSentence: sentence.text,
                              bookId,
                              chapterId
                            })
                          }
                          title="收藏词组"
                          className="p-1.5 rounded-lg hover:bg-black/10 cursor-pointer"
                        >
                          {isSaved ? (
                            <BookmarkCheck className="w-3.5 h-3.5" />
                          ) : (
                            <BookmarkPlus className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        <footer
          className="px-5 py-3 border-t flex items-center justify-between gap-3 shrink-0"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'var(--bg-subtle)'
          }}
        >
          <div className="text-[11px] text-muted truncate">
            {metaText
              ? metaText
              : hasChunks
                ? `${sentence.activeChunkSource === 'user' ? '我的切分' : 'AI 切分'} · ${activeChunks?.length ?? 0} 块意群`
                : '点击右侧按钮生成意群与深度语法解析'}
          </div>

          <button
            type="button"
            disabled={analyzeMutation.isPending}
            onClick={triggerDeepAnalysis}
            className="btn-primary py-1.5 px-3.5 text-xs shrink-0"
          >
            {analyzeMutation.isPending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>
              {sentence.analyzedLevel === 'none'
                ? 'AI 深度分析'
                : sentence.grammar
                  ? '重新深度精讲'
                  : '补充深度语法'}
            </span>
          </button>
        </footer>
      </aside>
    </div>
  );
}
