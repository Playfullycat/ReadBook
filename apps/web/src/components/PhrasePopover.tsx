import { useEffect, useMemo, useRef, useState } from 'react';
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
  Sparkles,
  AlertCircle
} from 'lucide-react';
import { api } from '../lib/api';
import { useTtsState } from '../lib/tts';
import { useOverlayLayer } from '../hooks/useOverlayLayer';
import { WordRootsPanel } from './WordRootsPanel';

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
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const { sentence, tokenIndex, spanStart, spanEnd, anchorRect } = target;
  const hasCustomSpan = spanStart !== undefined && spanEnd !== undefined && spanEnd > spanStart;

  const [preferWordOnly, setPreferWordOnly] = useState(false);
  const [forceAi, setForceAi] = useState(false);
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

  const instantPreprocessedHit: PhraseLookupResponse | null = useMemo(() => {
    if (hasCustomSpan || preferWordOnly || forceAi) return null;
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
      canEnhanceWithAi: false,
      chunk: enclosingChunk,
      phrase: hit,
      sentenceTranslation: sentence.translation,
      sentenceGrammar: sentence.grammar,
      source: 'preprocessed',
      latencyMs: 0
    };
  }, [hasCustomSpan, preferWordOnly, forceAi, sentence, tokenIndex, enclosingChunk]);

  useEffect(() => {
    setPreferWordOnly(false);
    setForceAi(false);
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
        preferWordOnly,
        forceAi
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
    forceAi,
    onSentenceUpdated
  ]);

  useOverlayLayer(true, onClose);

  useEffect(() => {
    const initialScrollY = window.scrollY;
    const onScroll = (e: Event) => {
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) {
        return;
      }
      if (Math.abs(window.scrollY - initialScrollY) > 28) {
        onClose();
      }
    };
    const onResize = () => onClose();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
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

  const vw = typeof document !== 'undefined' ? document.documentElement.clientWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const cardWidth = Math.min(352, vw - 24);
  const left = Math.max(12, Math.min(anchorRect.left, vw - cardWidth - 12));
  const availableBelow = vh - anchorRect.bottom - 16;
  const availableAbove = anchorRect.top - 16;
  const placeBelow = availableBelow >= 260 || availableBelow >= availableAbove;
  const maxHeight = Math.max(180, Math.min(500, placeBelow ? availableBelow : availableAbove));

  const isMainSaved = data ? savedKeys.has(data.text.toLowerCase()) : false;
  const chunkText = enclosingChunk
    ? joinTokens(sentence.tokens.slice(enclosingChunk.start, enclosingChunk.end + 1))
    : null;
  const isChunkSaved = chunkText ? savedKeys.has(chunkText.toLowerCase()) : false;

  return (
    <div
      ref={popoverRef}
      className="fixed z-[55] surface-card rounded-2xl shadow-2xl border overflow-hidden flex flex-col"
      style={{
        width: `${cardWidth}px`,
        left: `${left}px`,
        ...(placeBelow
          ? { top: `${anchorRect.bottom + 8}px` }
          : { bottom: `${vh - anchorRect.top + 8}px` }),
        maxHeight: `${maxHeight}px`,
        borderColor: 'var(--border-strong)'
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="px-4 py-3 border-b flex items-start justify-between gap-2 shrink-0"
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
            {data?.phonetic && (
              <span className="font-mono text-xs text-muted">/{data.phonetic}/</span>
            )}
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
            <div className="flex items-center gap-2 text-[11px] text-muted mt-0.5 flex-wrap">
              {data.lemma && data.lemma.toLowerCase() !== data.text.toLowerCase() && (
                <span>原形：{data.lemma}</span>
              )}
              <span className="inline-flex items-center gap-0.5">
                <Zap className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />
                {data.source === 'preprocessed'
                  ? '预处理词组'
                  : data.source === 'chapter_glossary'
                    ? '本篇语境词表'
                    : data.source === 'offline_dict'
                      ? '离线基础词典'
                      : data.source === 'phrase_cache'
                        ? '缓存命中'
                        : data.source === 'phrase_lexicon'
                          ? '历史词组库'
                          : data.source === 'local_fallback'
                            ? '本地词组库'
                            : 'AI 语境精讲'}
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onSpeak(data ? data.text : selectedSpanText)}
            aria-label="朗读词组"
            title="朗读词组"
            className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-secondary hover:text-primary hover:bg-black/5 cursor-pointer"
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
            aria-label="关闭释义卡片"
            className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="p-4 space-y-3 flex-1 min-h-0 overflow-y-auto">
        {loading ? (
          <div className="flex items-center gap-2.5 text-xs text-secondary py-3">
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent-primary)' }} />
            <span>
              {forceAi ? '正在调用 AI 结合本句精讲...' : '正在查询词组与语境释义...'}
            </span>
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
              {data.dictionaryMeaning && data.source === 'chapter_glossary' && (
                <p className="text-[11px] text-muted m-0 pt-0.5 leading-relaxed">
                  词典常见义：{data.dictionaryMeaning}
                </p>
              )}
              {data.source === 'offline_dict' && data.sentenceTranslation && (
                <p className="text-[11px] text-muted m-0 pt-0.5 leading-relaxed">
                  本句译文参考：{data.sentenceTranslation}
                </p>
              )}
            </div>

            {(!hasCustomSpan || (data.canEnhanceWithAi && !forceAi)) && (
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  {!hasCustomSpan && data.matchedType === 'phrase' && !preferWordOnly ? (
                    <button
                      type="button"
                      onClick={() => {
                        setForceAi(false);
                        setLiveResult(null);
                        setPreferWordOnly(true);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-primary cursor-pointer"
                    >
                      <ArrowLeftRight className="w-3 h-3" />
                      <span>仅看单词 “{clickedWord}” 原义</span>
                    </button>
                  ) : !hasCustomSpan && preferWordOnly ? (
                    <button
                      type="button"
                      onClick={() => {
                        setForceAi(false);
                        setLiveResult(null);
                        setPreferWordOnly(false);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      <ArrowLeftRight className="w-3 h-3" />
                      <span>返回整体词组释义</span>
                    </button>
                  ) : null}
                </div>

                {data.canEnhanceWithAi && !forceAi && (
                  <button
                    type="button"
                    onClick={() => {
                      setLiveResult(null);
                      setForceAi(true);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>AI 结合本句精讲</span>
                  </button>
                )}
              </div>
            )}

            {data.matchedType === 'word' && (
              <WordRootsPanel
                word={data.lemma || data.text}
                sentenceContext={sentence.text}
                wordRoots={data.wordRoots}
                canAnalyzeWithAi={data.canAnalyzeRootsWithAi}
                compact
              />
            )}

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
                    phonetic: data.phonetic ?? '',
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
