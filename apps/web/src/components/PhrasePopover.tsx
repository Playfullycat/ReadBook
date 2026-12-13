import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  joinTokens,
  type PhraseLookupResponse,
  type SentenceChunk,
  type SentenceRecord
} from '@readbook/shared';
import {
  Volume2,
  BookmarkPlus,
  BookmarkCheck,
  X,
  Loader2,
  BookOpenText,
  ArrowLeftRight,
  Zap,
  AlertCircle
} from 'lucide-react';
import { api } from '../lib/api';
import { useTtsState } from '../lib/tts';

export interface ActiveLookupTarget {
  sentence: SentenceRecord;
  tokenIndex: number;
  spanStart?: number;
  spanEnd?: number;
  anchorRect: {
    top: number;
    bottom: number;
    left: number;
    width: number;
  };
}

interface PhrasePopoverProps {
  target: ActiveLookupTarget;
  bookId: string;
  chapterId: string;
  onSpeak: (text: string) => void;
  onClose: () => void;
  onOpenSentenceDrawer: (sentence: SentenceRecord) => void;
  onSentenceUpdated: () => void;
}

export function PhrasePopover({
  target,
  bookId,
  chapterId,
  onSpeak,
  onClose,
  onOpenSentenceDrawer,
  onSentenceUpdated
}: PhrasePopoverProps) {
  const queryClient = useQueryClient();
  const ttsState = useTtsState();
  const { sentence, tokenIndex, spanStart, spanEnd, anchorRect } = target;
  const hasCustomSpan = spanStart !== undefined && spanEnd !== undefined && spanEnd > spanStart;

  const [preferWordOnly, setPreferWordOnly] = useState(false);
  const [liveResult, setLiveResult] = useState<PhraseLookupResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());

  const activeChunks =
    sentence.activeChunkSource === 'user' && sentence.userChunks
      ? sentence.userChunks
      : sentence.aiChunks;

  const enclosingChunk: SentenceChunk | null = useMemo(() => {
    const idx = spanStart ?? tokenIndex;
    return activeChunks?.find((c) => idx >= c.start && idx <= c.end) ?? null;
  }, [activeChunks, spanStart, tokenIndex]);

  // 0ms client-side instant hit if sentence was already preprocessed and clicked word is inside a phrase!
  const instantPreprocessedHit: PhraseLookupResponse | null = useMemo(() => {
    if (hasCustomSpan || preferWordOnly) return null;
    const hit = sentence.phrases?.find(
      (p) => tokenIndex >= p.start && tokenIndex <= p.end
    );
    if (!hit) return null;
    return {
      sentenceId: sentence.id,
      matchedType: 'phrase',
      start: hit.start,
      end: hit.end,
      text: hit.text,
      lemma: hit.lemma,
      category: hit.type,
      meaning: hit.meaning,
      note: hit.note,
      chunk: enclosingChunk,
      phrase: hit,
      sentenceTranslation: sentence.translation,
      sentenceGrammar: sentence.grammar,
      source: 'preprocessed',
      latencyMs: 0
    };
  }, [hasCustomSpan, preferWordOnly, sentence, tokenIndex, enclosingChunk]);

  useEffect(() => {
    setPreferWordOnly(false);
    setLiveResult(null);
    setErrorMsg(null);
  }, [sentence.id, tokenIndex, spanStart, spanEnd]);

  useEffect(() => {
    if (instantPreprocessedHit) {
      setLoading(false);
      setErrorMsg(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);

    api
      .lookupPhrase({
        sentenceId: sentence.id,
        tokenIndex,
        spanStart,
        spanEnd,
        preferWordOnly
      })
      .then((res) => {
        if (cancelled) return;
        setLiveResult(res);
        setLoading(false);
        if (res.source === 'ai_live' && res.matchedType === 'phrase') {
          onSentenceUpdated();
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : '查询失败');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    instantPreprocessedHit,
    sentence.id,
    tokenIndex,
    spanStart,
    spanEnd,
    preferWordOnly,
    onSentenceUpdated
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onViewportChange = () => onClose();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onViewportChange, { passive: true });
    window.addEventListener('resize', onViewportChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onViewportChange);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [onClose]);

  const saveVocabMutation = useMutation({
    mutationFn: api.createVocabItem,
    onSuccess: (res) => {
      setSavedKeys((prev) => new Set(prev).add(res.item.text.toLowerCase()));
      queryClient.invalidateQueries({ queryKey: ['vocab'] });
    }
  });

  const data = instantPreprocessedHit ?? liveResult;
  const clickedWord = sentence.tokens[tokenIndex] ?? '';
  const selectedSpanText = hasCustomSpan
    ? joinTokens(sentence.tokens.slice(spanStart!, spanEnd! + 1))
    : clickedWord;

  // Smart viewport positioning (clamped cleanly so it never overflows left/right/bottom)
  const POPOVER_W = 360;
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const centerX = anchorRect.left + anchorRect.width / 2;
  const left = Math.max(12, Math.min(viewportW - POPOVER_W - 12, centerX - POPOVER_W / 2));
  const openAbove = anchorRect.bottom + 310 > viewportH && anchorRect.top > 280;
  const top = openAbove ? Math.max(12, anchorRect.top - 10) : anchorRect.bottom + 10;

  const isMainSaved = data ? savedKeys.has(data.text.toLowerCase()) : false;
  const chunkText = enclosingChunk
    ? joinTokens(sentence.tokens.slice(enclosingChunk.start, enclosingChunk.end + 1))
    : null;
  const isChunkSaved = chunkText ? savedKeys.has(chunkText.toLowerCase()) : false;

  return (
    <div
      className="fixed z-50 surface-card rounded-2xl shadow-2xl border overflow-hidden"
      style={{
        width: `${Math.min(POPOVER_W, viewportW - 24)}px`,
        left: `${left}px`,
        top: `${top}px`,
        transform: openAbove ? 'translateY(-100%)' : undefined,
        borderColor: 'var(--border-strong)'
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top Bar */}
      <div
        className="px-4 py-3 border-b flex items-start justify-between gap-2"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-subtle)'
        }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-reading-serif text-lg font-bold leading-snug break-words">
              {data ? data.text : selectedSpanText}
            </span>
            {data && (
              <span
                className="text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                style={
                  data.matchedType === 'phrase'
                    ? {
                        backgroundColor: 'var(--phrase-bg)',
                        color: 'var(--phrase-border)'
                      }
                    : {
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent-primary)'
                      }
                }
              >
                {data.category}
              </span>
            )}
          </div>
          {data && (
            <div className="flex items-center gap-2 text-[11px] text-muted mt-0.5">
              {data.lemma && data.lemma.toLowerCase() !== data.text.toLowerCase() && (
                <span>原形：{data.lemma}</span>
              )}
              <span className="inline-flex items-center gap-0.5">
                <Zap className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />
                {data.source === 'preprocessed'
                  ? '预处理秒开 (0ms)'
                  : data.source === 'phrase_cache'
                    ? `缓存命中 (${data.latencyMs}ms)`
                    : data.source === 'local_fallback'
                      ? '本地词组库'
                      : `AI 语境解析 (${data.latencyMs}ms)`}
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onSpeak(data ? data.text : selectedSpanText)}
            title="朗读词组/单词"
            className="p-1.5 rounded-lg text-secondary hover:text-primary hover:bg-black/5 cursor-pointer"
          >
            {ttsState.status === 'loading' &&
            ttsState.activeText === (data ? data.text : selectedSpanText) ? (
              <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent-primary)' }} />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭词组弹窗"
            className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-4 space-y-3">
        {loading ? (
          <div className="flex items-center gap-2.5 text-xs text-secondary py-3">
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent-primary)' }} />
            <span>正在结合上下文识别整体词组与释义...</span>
          </div>
        ) : errorMsg ? (
          <div className="text-xs text-red-600 bg-red-500/10 border border-red-500/20 rounded-xl p-3 space-y-1.5">
            <div className="flex items-center gap-1.5 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            {errorMsg.includes('系统设置') && (
              <Link
                to="/settings"
                className="inline-block font-semibold underline"
                style={{ color: 'var(--accent-primary)' }}
              >
                前往系统设置配置 AI Key →
              </Link>
            )}
          </div>
        ) : data ? (
          <>
            <div className="space-y-1">
              <div className="text-sm font-semibold text-primary leading-relaxed">
                {data.meaning}
              </div>
              {data.note && (
                <p className="text-xs text-secondary leading-relaxed m-0">{data.note}</p>
              )}
              {data.wordMeaning && data.matchedType === 'phrase' && (
                <p className="text-[11px] text-muted m-0 pt-0.5">
                  单词本义参考：{data.wordMeaning}
                </p>
              )}
            </div>

            {/* Phrase <-> Word toggle when clicked word is part of a multi-word phrase */}
            {!hasCustomSpan && (
              <div className="flex items-center gap-2">
                {data.matchedType === 'phrase' && !preferWordOnly ? (
                  <button
                    type="button"
                    onClick={() => setPreferWordOnly(true)}
                    className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-primary cursor-pointer"
                  >
                    <ArrowLeftRight className="w-3 h-3" />
                    <span>仅看单词 “{clickedWord}” 原义</span>
                  </button>
                ) : preferWordOnly ? (
                  <button
                    type="button"
                    onClick={() => setPreferWordOnly(false)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    <ArrowLeftRight className="w-3 h-3" />
                    <span>返回整体词组释义</span>
                  </button>
                ) : null}
              </div>
            )}

            {/* Enclosing Semantic Chunk Info */}
            {chunkText && enclosingChunk && (
              <div
                className="rounded-xl p-2.5 border text-xs space-y-1"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">
                    所属意群 {enclosingChunk.role ? `· ${enclosingChunk.role}` : ''}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onSpeak(chunkText)}
                      title="整块朗读该意群"
                      className="p-1 rounded hover:bg-black/5 text-muted hover:text-primary cursor-pointer"
                    >
                      <Volume2 className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isChunkSaved || saveVocabMutation.isPending}
                      onClick={() =>
                        saveVocabMutation.mutate({
                          text: chunkText,
                          lemma: chunkText.toLowerCase(),
                          kind: 'chunk',
                          meaning: enclosingChunk.gloss || data.meaning,
                          phonetic: '',
                          note: enclosingChunk.role ? `意群角色：${enclosingChunk.role}` : '',
                          contextSentence: sentence.text,
                          bookId,
                          chapterId
                        })
                      }
                      title="收藏整块意群"
                      className="text-[11px] font-medium px-1.5 py-0.5 rounded hover:bg-black/5 cursor-pointer"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      {isChunkSaved ? '已藏意群' : '+ 藏意群'}
                    </button>
                  </div>
                </div>
                <div className="font-reading-serif text-sm">{chunkText}</div>
                {enclosingChunk.gloss && (
                  <div className="text-[11px] text-secondary">{enclosingChunk.gloss}</div>
                )}
              </div>
            )}

            {/* Action Footer */}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isMainSaved || saveVocabMutation.isPending}
                onClick={() =>
                  saveVocabMutation.mutate({
                    text: data.text,
                    lemma: data.lemma,
                    kind: data.matchedType === 'phrase' ? 'phrase' : 'word',
                    meaning: data.meaning,
                    phonetic: '',
                    note: data.note ?? '',
                    contextSentence: sentence.text,
                    bookId,
                    chapterId
                  })
                }
                className="btn-primary flex-1 py-1.5 text-xs"
              >
                {isMainSaved ? (
                  <>
                    <BookmarkCheck className="w-3.5 h-3.5" />
                    <span>已收藏至词组本</span>
                  </>
                ) : (
                  <>
                    <BookmarkPlus className="w-3.5 h-3.5" />
                    <span>
                      {data.matchedType === 'phrase' ? '收藏整个词组' : '加入词组本'}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSentenceDrawer(sentence);
                }}
                className="btn-secondary py-1.5 px-2.5 text-xs"
              >
                <BookOpenText className="w-3.5 h-3.5" />
                <span>整句解析</span>
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
