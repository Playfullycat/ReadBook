import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { joinTokens, type SentenceRecord } from '@readbook/shared';
import {
  X,
  Volume2,
  Sparkles,
  Loader2,
  BookmarkPlus,
  BookmarkCheck,
  Scissors,
  AlertCircle
} from 'lucide-react';
import { api } from '../lib/api';
import { useTtsState } from '../lib/tts';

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

  const analyzeMutation = useMutation({
    mutationFn: (params: { mode: 'standard' | 'deep'; force?: boolean }) =>
      api.analyzeSentence(sentence.id, params),
    onSuccess: (res) => {
      setErrorMsg(null);
      setMetaText(
        res.cached
          ? `本地缓存命中 · ${res.latencyMs}ms`
          : `AI 分析已保存 · ${res.latencyMs}ms`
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const sentenceSpeakId = `sent:${sentence.id}`;
  const isThisSentenceActive =
    ttsState.activeId === sentenceSpeakId ||
    ttsState.activeText === sentence.text.replace(/\s+/g, ' ').trim();

  return (
    <div
      className="fixed inset-0 z-40 bg-black/35 flex justify-end"
      onClick={onClose}
    >
      <aside
        className="w-full sm:w-[440px] max-w-full h-full border-l flex flex-col shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-5 py-4 border-b flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <span className="font-bold text-sm">整句意群与语法解析</span>
            <span
              className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent-primary)'
              }}
            >
              {sentence.analyzedLevel === 'none' ? '未分析' : sentence.analyzedLevel}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭解析抽屉"
            className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Original Sentence Card */}
          <div
            className="rounded-2xl p-4 border space-y-3"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)'
            }}
          >
            <p className="font-reading-serif text-base leading-relaxed m-0">
              {sentence.text}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onSpeak(sentence.text, sentenceSpeakId)}
                className="btn-secondary py-1.5 px-2.5 text-xs"
              >
                {ttsState.status === 'loading' && isThisSentenceActive ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
                <span>
                  {ttsState.status === 'playing' && isThisSentenceActive
                    ? '停止朗读'
                    : '朗读全句'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEnterManualChunking(sentence.id);
                }}
                className="btn-secondary py-1.5 px-2.5 text-xs"
              >
                <Scissors className="w-3.5 h-3.5" />
                <span>手动划分意群</span>
              </button>

              <button
                type="button"
                disabled={analyzeMutation.isPending}
                onClick={() =>
                  analyzeMutation.mutate({
                    mode: sentence.analyzedLevel === 'none' ? 'standard' : 'deep',
                    force: sentence.analyzedLevel === 'deep'
                  })
                }
                className="btn-primary py-1.5 px-3 text-xs ml-auto"
              >
                {analyzeMutation.isPending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>
                  {sentence.analyzedLevel === 'none'
                    ? 'AI 分析本句'
                    : sentence.grammar
                      ? '重新深度分析'
                      : '补充深度语法'}
                </span>
              </button>
            </div>
            {metaText && <div className="text-[11px] text-muted">{metaText}</div>}
          </div>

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
                  去系统设置配置 →
                </Link>
              )}
            </div>
          )}

          {/* Natural Translation */}
          {sentence.translation && (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold text-muted uppercase tracking-wider m-0">
                自然中文意译
              </h3>
              <div
                className="rounded-xl p-3.5 text-sm leading-relaxed"
                style={{ backgroundColor: 'var(--bg-subtle)' }}
              >
                {sentence.translation}
              </div>
            </section>
          )}

          {/* Chunk-by-chunk Linear Breakdown */}
          {activeChunks && activeChunks.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-muted uppercase tracking-wider m-0">
                  意群逐块顺译（{sentence.activeChunkSource === 'user' ? '我的切分' : 'AI 切分'}）
                </h3>
                <span className="text-[11px] text-muted">点击喇叭按意群跟读</span>
              </div>
              <div className="space-y-2">
                {activeChunks.map((chunk, idx) => {
                  const text = joinTokens(sentence.tokens.slice(chunk.start, chunk.end + 1));
                  const isSaved = savedSet.has(text.toLowerCase());
                  return (
                    <div
                      key={idx}
                      className="rounded-xl p-3 border flex items-start justify-between gap-3"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)'
                      }}
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-reading-serif text-sm font-medium">{text}</div>
                        <div className="flex items-center gap-1.5 flex-wrap text-xs text-secondary">
                          {chunk.role && (
                            <span
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                color: 'var(--accent-primary)'
                              }}
                            >
                              {chunk.role}
                            </span>
                          )}
                          {chunk.gloss && <span>{chunk.gloss}</span>}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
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

          {/* Recognized Phrases */}
          {sentence.phrases && sentence.phrases.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-muted uppercase tracking-wider m-0">
                本句核心词组 / 固定搭配
              </h3>
              <div className="space-y-2">
                {sentence.phrases.map((ph, idx) => {
                  const isSaved = savedSet.has(ph.text.toLowerCase());
                  return (
                    <div
                      key={idx}
                      className="rounded-xl p-3 border flex items-start justify-between gap-3"
                      style={{
                        backgroundColor: 'var(--phrase-bg)',
                        borderColor: 'var(--phrase-border)'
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

                      <div className="flex items-center gap-1 shrink-0">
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

          {/* Deep Grammar Skeleton */}
          {sentence.grammar && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-muted uppercase tracking-wider m-0">
                语法主干与长难句拆解
              </h3>
              <div
                className="rounded-xl p-3.5 border space-y-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <div className="leading-relaxed">
                  <span className="font-semibold text-secondary">主干：</span>
                  <span>{sentence.grammar.skeleton}</span>
                </div>
                {sentence.grammar.points.length > 0 && (
                  <ul className="m-0 pl-4 space-y-1 text-secondary">
                    {sentence.grammar.points.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}
        </div>
      </aside>
    </div>
  );
}
