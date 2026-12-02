import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_READER_SETTINGS,
  needsSpaceBetweenTokens,
  type ReaderSettings,
  type ReaderTheme,
  type SentenceChunk,
  type SentenceRecord,
  type WorkoutPlan
} from '@readbook/shared';
import {
  ArrowLeft,
  List,
  Type,
  ChevronLeft,
  ChevronRight,
  Loader2,
  X,
  Check,
  AlertCircle,
  BookOpen,
  Zap,
  CheckCircle2,
  Scissors,
  BookOpenText,
  Sparkles,
  Flame,
  Wand2
} from 'lucide-react';
import { api } from '../lib/api';
import { usePreprocessEvents } from '../hooks/usePreprocessEvents';
import { useThemeStore } from '../store/theme';
import { PhrasePopover, type ActiveLookupTarget } from '../components/PhrasePopover';
import { SentenceDrawer } from '../components/SentenceDrawer';
import { ManualChunkEditor } from '../components/ManualChunkEditor';
import { ChunkWorkoutModal } from '../components/ChunkWorkoutModal';

type ReadingVisualMode = 'plain' | 'chunks' | 'gloss';

function renderChunkDelimiter(style: ReaderSettings['chunkDelimiterStyle']) {
  if (style === 'slash') {
    return (
      <span
        className="mx-1.5 font-sans font-semibold select-none opacity-70"
        style={{ color: 'var(--chunk-delim)' }}
      >
        /
      </span>
    );
  }
  if (style === 'pipe') {
    return (
      <span
        className="mx-1.5 font-sans font-semibold select-none opacity-70"
        style={{ color: 'var(--chunk-delim)' }}
      >
        |
      </span>
    );
  }
  if (style === 'gap') {
    return <span className="inline-block w-5" aria-hidden="true" />;
  }
  return <span className="inline-block w-1.5" aria-hidden="true" />;
}

interface CustomSelectionHint {
  sentence: SentenceRecord;
  spanStart: number;
  spanEnd: number;
  rect: { top: number; bottom: number; left: number; width: number };
}

export function ReaderPage() {
  const { bookId = '', chapterIndex: chapterParam = '0' } = useParams();
  const chapterIndex = Math.max(0, Number.parseInt(chapterParam, 10) || 0);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { setTheme } = useThemeStore();
  usePreprocessEvents(true);

  const [tocOpen, setTocOpen] = useState(false);
  const [typoOpen, setTypoOpen] = useState(false);
  const [ppMenuOpen, setPpMenuOpen] = useState(false);
  const [reader, setReader] = useState<ReaderSettings>(DEFAULT_READER_SETTINGS);

  // Stage 4 interactive reading states
  const [lookupTarget, setLookupTarget] = useState<ActiveLookupTarget | null>(null);
  const [drawerSentenceId, setDrawerSentenceId] = useState<string | null>(null);
  const [chunkEditMode, setChunkEditMode] = useState(false);
  const [editingSentenceId, setEditingSentenceId] = useState<string | null>(null);
  const [hoveredPhraseKey, setHoveredPhraseKey] = useState<string | null>(null);
  const [customSelHint, setCustomSelHint] = useState<CustomSelectionHint | null>(null);

  // Stage 5 Pre-reading optional workout state
  const [warmupPlan, setWarmupPlan] = useState<WorkoutPlan | null>(null);
  const [warmupDuration, setWarmupDuration] = useState<2 | 3 | 5>(3);
  const [warmupBannerDismissed, setWarmupBannerDismissed] = useState(false);
  const [warmupError, setWarmupError] = useState<string | null>(null);

  // Stage 6 In-reader novel continuation state
  const [nextDirectionHint, setNextDirectionHint] = useState('');
  const [continueError, setContinueError] = useState<string | null>(null);

  const [currentParagraph, setCurrentParagraph] = useState(0);
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  const paragraphRefs = useRef<Map<number, HTMLElement>>(new Map());
  const restoredForChapterRef = useRef<string | null>(null);
  const lastSavedRef = useRef<{ key: string; para: number } | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const readerSaveTimerRef = useRef<number | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: api.getSettings
  });

  const bookQuery = useQuery({
    queryKey: ['book', bookId],
    queryFn: () => api.getBookDetail(bookId),
    enabled: Boolean(bookId)
  });

  const chapterQuery = useQuery({
    queryKey: ['chapter', bookId, chapterIndex],
    queryFn: () => api.getChapterContent(bookId, chapterIndex),
    enabled: Boolean(bookId)
  });

  const jobsQuery = useQuery({
    queryKey: ['preprocess-jobs'],
    queryFn: () => api.listPreprocessJobs()
  });

  const saveReaderMutation = useMutation({
    mutationFn: api.updateReaderSettings,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
    }
  });

  const startChapterPreprocessMutation = useMutation({
    mutationFn: (mode: 'light' | 'standard' | 'deep') =>
      api.startPreprocessJob({
        bookId,
        mode,
        scope: 'chapters',
        chapterIndices: [chapterIndex],
        firstN: 1
      }),
    onSuccess: () => {
      setPpMenuOpen(false);
      queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] });
    }
  });

  const loadWarmupMutation = useMutation({
    mutationFn: (duration: 2 | 3 | 5) =>
      api.getPreReadingWorkout(bookId, chapterIndex, duration),
    onSuccess: (res) => {
      setWarmupError(null);
      setWarmupPlan(res.plan);
    },
    onError: (err) => {
      setWarmupError(err instanceof Error ? err.message : '加载阅读前热身失败');
    }
  });

  const skipWarmupMutation = useMutation({
    mutationFn: () => api.skipPreReadingWorkout(bookId, chapterIndex),
    onSuccess: () => {
      setWarmupBannerDismissed(true);
      queryClient.invalidateQueries({ queryKey: ['chapter', bookId, chapterIndex] });
    }
  });

  const continueNovelMutation = useMutation({
    mutationFn: () =>
      api.continueStudioNovel(bookId, {
        directionHint: nextDirectionHint.trim(),
        annotateChunks: true
      }),
    onSuccess: (res) => {
      setContinueError(null);
      setNextDirectionHint('');
      queryClient.invalidateQueries({ queryKey: ['book', bookId] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
      navigate(`/read/${bookId}/${res.newChapterIndex}`);
    },
    onError: (err) => {
      setContinueError(err instanceof Error ? err.message : '续写下一章失败');
    }
  });

  useEffect(() => {
    if (settingsQuery.data?.reader) {
      setReader(settingsQuery.data.reader);
      setTheme(settingsQuery.data.reader.theme);
    }
  }, [settingsQuery.data, setTheme]);

  const visualMode: ReadingVisualMode = !reader.showChunkDelimiters
    ? 'plain'
    : reader.showChunkGloss
      ? 'gloss'
      : 'chunks';

  const updateReaderPref = useCallback(
    (patch: Partial<ReaderSettings>) => {
      setReader((prev) => {
        const next = { ...prev, ...patch };
        if (patch.theme) {
          setTheme(patch.theme);
        }
        if (readerSaveTimerRef.current) {
          window.clearTimeout(readerSaveTimerRef.current);
        }
        readerSaveTimerRef.current = window.setTimeout(() => {
          saveReaderMutation.mutate(next);
        }, 450);
        return next;
      });
    },
    [saveReaderMutation, setTheme]
  );

  const setVisualMode = (mode: ReadingVisualMode) => {
    if (mode === 'plain') {
      updateReaderPref({ showChunkDelimiters: false, showChunkGloss: false });
    } else if (mode === 'chunks') {
      updateReaderPref({ showChunkDelimiters: true, showChunkGloss: false });
    } else {
      updateReaderPref({ showChunkDelimiters: true, showChunkGloss: true });
    }
  };

  const persistProgress = useCallback(
    (paraIdx: number) => {
      if (!bookId) return;
      const chapterKey = `${bookId}:${chapterIndex}`;
      if (
        lastSavedRef.current &&
        lastSavedRef.current.key === chapterKey &&
        lastSavedRef.current.para === paraIdx
      ) {
        return;
      }

      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }

      setSaveState('saving');
      saveTimerRef.current = window.setTimeout(async () => {
        try {
          await api.saveReadingProgress(bookId, chapterIndex, paraIdx);
          lastSavedRef.current = { key: chapterKey, para: paraIdx };
          setSaveState('saved');
          queryClient.invalidateQueries({ queryKey: ['books'] });
        } catch {
          setSaveState('idle');
        }
      }, 700);
    },
    [bookId, chapterIndex, queryClient]
  );

  useEffect(() => {
    setLookupTarget(null);
    setDrawerSentenceId(null);
    setEditingSentenceId(null);
    setCustomSelHint(null);
    setWarmupPlan(null);
    setWarmupBannerDismissed(false);
    setWarmupError(null);
    setRestoredNotice(null);
    paragraphRefs.current.clear();
  }, [bookId, chapterIndex]);

  useEffect(() => {
    const data = chapterQuery.data;
    if (!data) return;
    const chapterKey = `${bookId}:${chapterIndex}`;
    if (restoredForChapterRef.current === chapterKey) return;
    restoredForChapterRef.current = chapterKey;

    const savedPara = data.chapter.progressParagraph;
    setCurrentParagraph(savedPara);

    if (savedPara > 0) {
      window.requestAnimationFrame(() => {
        const el = paragraphRefs.current.get(savedPara);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          setRestoredNotice(`已恢复至上次阅读位置（第 ${savedPara + 1} 段）`);
          window.setTimeout(() => setRestoredNotice(null), 3200);
        }
      });
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      persistProgress(0);
    }
  }, [bookId, chapterIndex, chapterQuery.data, persistProgress]);

  useEffect(() => {
    const data = chapterQuery.data;
    if (!data || data.paragraphs.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .map((e) => Number(e.target.getAttribute('data-paragraph-index')))
          .filter((n) => Number.isFinite(n))
          .sort((a, b) => a - b);

        if (visible.length > 0) {
          const topIdx = visible[0];
          setCurrentParagraph(topIdx);
          persistProgress(topIdx);
        }
      },
      {
        rootMargin: '-12% 0px -68% 0px',
        threshold: 0.05
      }
    );

    paragraphRefs.current.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [chapterQuery.data, persistProgress]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (readerSaveTimerRef.current) window.clearTimeout(readerSaveTimerRef.current);
    };
  }, []);

  const refreshChapter = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['chapter', bookId, chapterIndex] });
    queryClient.invalidateQueries({ queryKey: ['book', bookId] });
    queryClient.invalidateQueries({ queryKey: ['books'] });
  }, [queryClient, bookId, chapterIndex]);

  const sentenceById = useMemo(() => {
    const map = new Map<string, SentenceRecord>();
    if (!chapterQuery.data) return map;
    for (const para of chapterQuery.data.paragraphs) {
      for (const s of para.sentences) {
        map.set(s.id, s);
      }
    }
    return map;
  }, [chapterQuery.data]);

  const drawerSentence = drawerSentenceId ? sentenceById.get(drawerSentenceId) ?? null : null;

  const activeBookJob = useMemo(() => {
    const jobs = jobsQuery.data?.jobs ?? [];
    return jobs.find(
      (j) =>
        j.bookId === bookId &&
        (j.status === 'running' || j.status === 'queued') &&
        j.targetChapters.includes(chapterIndex)
    );
  }, [jobsQuery.data, bookId, chapterIndex]);

  const speakText = useCallback(
    (text: string) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'en-US';
      utter.rate = reader.speechRate || 0.95;
      window.speechSynthesis.speak(utter);
    },
    [reader.speechRate]
  );

  // Detect custom multi-word drag selection inside a sentence
  const handleArticleMouseUp = useCallback(() => {
    if (chunkEditMode) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      setCustomSelHint(null);
      return;
    }

    const findTokenNode = (node: Node | null): HTMLElement | null => {
      let cur: Node | null = node;
      while (cur && cur !== document.body) {
        if (cur instanceof HTMLElement && cur.dataset.sentenceId && cur.dataset.tokenIdx) {
          return cur;
        }
        cur = cur.parentNode;
      }
      return null;
    };

    const startEl = findTokenNode(sel.anchorNode);
    const endEl = findTokenNode(sel.focusNode);
    if (!startEl || !endEl) {
      setCustomSelHint(null);
      return;
    }

    if (startEl.dataset.sentenceId !== endEl.dataset.sentenceId) {
      setCustomSelHint(null);
      return;
    }

    const idxA = Number(startEl.dataset.tokenIdx);
    const idxB = Number(endEl.dataset.tokenIdx);
    const spanStart = Math.min(idxA, idxB);
    const spanEnd = Math.max(idxA, idxB);
    if (spanEnd <= spanStart) {
      setCustomSelHint(null);
      return;
    }

    const sentence = sentenceById.get(startEl.dataset.sentenceId!);
    if (!sentence) return;

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    setCustomSelHint({
      sentence,
      spanStart,
      spanEnd,
      rect: {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        width: rect.width
      }
    });
  }, [chunkEditMode, sentenceById]);

  const handleTokenClick = (
    e: React.MouseEvent<HTMLSpanElement>,
    sentence: SentenceRecord,
    tokenIdx: number
  ) => {
    e.stopPropagation();
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 1) {
      return;
    }

    if (chunkEditMode) {
      setEditingSentenceId(sentence.id);
      return;
    }

    const token = sentence.tokens[tokenIdx] ?? '';
    // Ignore clicks on standalone punctuation
    if (/^[\p{P}\p{S}]+$/u.test(token)) {
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    setCustomSelHint(null);
    setLookupTarget({
      sentence,
      tokenIndex: tokenIdx,
      anchorRect: {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        width: rect.width
      }
    });
  };

  const goToChapter = (nextIdx: number) => {
    setTocOpen(false);
    navigate(`/read/${bookId}/${nextIdx}`);
  };

  if (chapterQuery.isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center gap-2.5 text-secondary">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span>正在打开章节...</span>
      </div>
    );
  }

  if (chapterQuery.isError || !chapterQuery.data) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="surface-card rounded-2xl p-6 max-w-md w-full space-y-4 text-center">
          <AlertCircle className="w-8 h-8 mx-auto text-amber-600" />
          <div className="space-y-1">
            <h2 className="font-bold text-base">无法加载该章节</h2>
            <p className="text-xs text-secondary">该书籍可能已被删除或章节编号无效。</p>
          </div>
          <Link to="/" className="btn-primary no-underline w-full">
            返回我的书架
          </Link>
        </div>
      </div>
    );
  }

  const { book, chapter, paragraphs } = chapterQuery.data;
  const chapters = bookQuery.data?.chapters ?? [];
  const hasPrev = chapterIndex > 0;
  const hasNext = chapterIndex < book.totalChapters - 1;

  const fontClass =
    reader.fontFamily === 'serif'
      ? 'font-reading-serif'
      : reader.fontFamily === 'mono'
        ? 'font-reading-mono'
        : 'font-reading-sans';

  const renderTokensSpan = (
    sentence: SentenceRecord,
    start: number,
    end: number
  ) => {
    const nodes: React.ReactNode[] = [];
    for (let i = start; i <= end && i < sentence.tokens.length; i++) {
      const token = sentence.tokens[i];
      const phrase = sentence.phrases?.find((p) => i >= p.start && i <= p.end);
      const phraseKey = phrase ? `${sentence.id}:${phrase.start}:${phrase.end}` : null;
      const isPhraseHovered = phraseKey !== null && hoveredPhraseKey === phraseKey;
      const isActiveLookup =
        lookupTarget?.sentence.id === sentence.id &&
        ((lookupTarget.spanStart !== undefined &&
          lookupTarget.spanEnd !== undefined &&
          i >= lookupTarget.spanStart &&
          i <= lookupTarget.spanEnd) ||
          (phrase &&
            lookupTarget.spanStart === undefined &&
            lookupTarget.tokenIndex >= phrase.start &&
            lookupTarget.tokenIndex <= phrase.end) ||
          lookupTarget.tokenIndex === i);

      const spaceBefore = i > start && needsSpaceBetweenTokens(sentence.tokens[i - 1], token);
      const isPunct = /^[\p{P}\p{S}]+$/u.test(token);

      nodes.push(
        <span key={i}>
          {spaceBefore ? ' ' : ''}
          <span
            data-sentence-id={sentence.id}
            data-token-idx={i}
            onClick={(e) => handleTokenClick(e, sentence, i)}
            onMouseEnter={() => {
              if (phraseKey) setHoveredPhraseKey(phraseKey);
            }}
            onMouseLeave={() => {
              if (phraseKey) setHoveredPhraseKey(null);
            }}
            className={`transition-colors duration-100 rounded-[4px] ${
              isPunct ? '' : 'cursor-pointer hover:bg-teal-700/12'
            } ${phrase ? 'border-b px-0.5' : ''}`}
            style={{
              backgroundColor: isActiveLookup
                ? 'var(--accent-soft)'
                : isPhraseHovered
                  ? 'rgba(217, 119, 6, 0.26)'
                  : phrase
                    ? 'var(--phrase-bg)'
                    : undefined,
              borderColor: phrase ? 'var(--phrase-border)' : undefined
            }}
          >
            {token}
          </span>
        </span>
      );
    }
    return nodes;
  };

  return (
    <div
      className="min-h-screen flex flex-col"
      onClick={() => {
        setLookupTarget(null);
        setCustomSelHint(null);
        setTypoOpen(false);
        setPpMenuOpen(false);
      }}
    >
      {/* Sticky Top Reader Bar */}
      <header
        className="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
          borderColor: 'var(--border-subtle)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="max-w-5xl mx-auto px-3 sm:px-4 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 min-w-0">
            <Link
              to="/"
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-secondary hover:text-primary hover:bg-black/5 no-underline shrink-0 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">书架</span>
            </Link>

            <button
              type="button"
              onClick={() => setTocOpen(true)}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-secondary hover:text-primary hover:bg-black/5 cursor-pointer shrink-0 transition-colors"
            >
              <List className="w-4 h-4" />
              <span className="hidden sm:inline">目录</span>
            </button>

            <div
              className="h-4 w-px mx-1 hidden md:block"
              style={{ backgroundColor: 'var(--border-subtle)' }}
            />

            <div className="min-w-0 hidden md:block">
              <div className="text-xs font-semibold truncate max-w-[200px]">{book.title}</div>
              <div className="text-[11px] text-muted truncate max-w-[200px]">
                {chapter.title} · {chapterIndex + 1}/{book.totalChapters}
              </div>
            </div>
          </div>

          {/* Center / Right Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Visual Mode Segmented Control: 原文 / 意群 / 顺译 */}
            <div
              className="inline-flex p-0.5 rounded-lg border text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)'
              }}
            >
              {(
                [
                  { id: 'plain', label: '原文' },
                  { id: 'chunks', label: '意群' },
                  { id: 'gloss', label: '顺译' }
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setVisualMode(m.id)}
                  className="px-2 sm:px-2.5 py-1 rounded-md cursor-pointer transition-colors"
                  style={
                    visualMode === m.id
                      ? {
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--accent-primary)',
                          boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                        }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  {m.label}
                </button>
              ))}
            </div>

            {/* Pre-Reading Warm-up Manual Trigger */}
            <button
              type="button"
              disabled={loadWarmupMutation.isPending}
              onClick={() => loadWarmupMutation.mutate(warmupDuration)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)'
              }}
              title="启动本章 3 分钟阅读前意群热身训练"
            >
              {loadWarmupMutation.isPending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Flame className="w-3.5 h-3.5" style={{ color: 'var(--phrase-border)' }} />
              )}
              <span className="hidden lg:inline">读前热身</span>
            </button>

            {/* Manual Chunking Mode Toggle */}
            <button
              type="button"
              onClick={() => {
                setChunkEditMode((v) => {
                  const next = !v;
                  if (!next) setEditingSentenceId(null);
                  setLookupTarget(null);
                  setCustomSelHint(null);
                  return next;
                });
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
              style={{
                borderColor: chunkEditMode ? 'var(--accent-primary)' : 'var(--border-subtle)',
                backgroundColor: chunkEditMode ? 'var(--accent-primary)' : 'var(--bg-surface)',
                color: chunkEditMode ? '#ffffff' : 'var(--text-primary)'
              }}
              title="开启手动划分意群模式：点击任意句子即可自由添加/取消分隔符"
            >
              <Scissors className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{chunkEditMode ? '退出划分' : '划分意群'}</span>
            </button>

            {/* Chapter Preprocess Trigger / Live Progress */}
            <div className="relative">
              {activeBookJob ? (
                <div
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-primary)',
                    color: 'var(--accent-primary)'
                  }}
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{activeBookJob.progressPct}%</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setPpMenuOpen((v) => !v);
                    setTypoOpen(false);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                  style={{
                    borderColor:
                      chapter.analysisStatus === 'done'
                        ? 'var(--accent-primary)'
                        : 'var(--border-subtle)',
                    backgroundColor:
                      chapter.analysisStatus === 'done' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    color:
                      chapter.analysisStatus === 'done'
                        ? 'var(--accent-primary)'
                        : 'var(--text-primary)'
                  }}
                  title="AI 批量预处理本章意群与词组"
                >
                  {chapter.analysisStatus === 'done' ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <Zap className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                  )}
                  <span className="hidden lg:inline">
                    {chapter.analysisStatus === 'done' ? '已预处理' : '预处理本章'}
                  </span>
                </button>
              )}

              {ppMenuOpen && (
                <div
                  className="surface-card rounded-2xl p-4 w-64 shadow-xl absolute right-0 top-11 z-40 space-y-2.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold">批量预处理本章</span>
                    <button
                      type="button"
                      onClick={() => setPpMenuOpen(false)}
                      className="p-1 text-muted hover:text-primary cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-[11px] text-muted m-0 leading-relaxed">
                    预处理完成后，点击任意单词将 0ms 自动命中整体词组并秒开释义。
                  </p>
                  {(
                    [
                      { id: 'light', label: '轻量级（最快）', desc: '意群分隔 + 词组识别 + 顺译' },
                      { id: 'standard', label: '标准级（推荐）', desc: '含全句自然中文翻译' },
                      { id: 'deep', label: '深度精读级', desc: '附加语法主干与长难句拆解' }
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={startChapterPreprocessMutation.isPending}
                      onClick={() => startChapterPreprocessMutation.mutate(opt.id)}
                      className="w-full text-left rounded-xl p-2.5 border hover:border-teal-700/50 cursor-pointer transition-colors"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)'
                      }}
                    >
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div className="text-[11px] text-muted">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Typography Button */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setTypoOpen((v) => !v);
                  setPpMenuOpen(false);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                style={{
                  borderColor: typoOpen ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  backgroundColor: typoOpen ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  color: typoOpen ? 'var(--accent-primary)' : 'var(--text-primary)'
                }}
              >
                <Type className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">排版</span>
              </button>

              {typoOpen && (
                <div
                  className="surface-card rounded-2xl p-4 w-72 shadow-xl absolute right-0 top-11 z-40 space-y-4"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold">阅读排版与意群样式</span>
                    <button
                      type="button"
                      onClick={() => setTypoOpen(false)}
                      className="p-1 rounded text-muted hover:text-primary cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'light', label: '浅色' },
                        { id: 'sepia', label: '护眼' },
                        { id: 'dark', label: '暗黑' }
                      ] as Array<{ id: ReaderTheme; label: string }>
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => updateReaderPref({ theme: t.id })}
                        className="py-1.5 rounded-lg text-xs font-medium border cursor-pointer"
                        style={{
                          borderColor:
                            reader.theme === t.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          backgroundColor:
                            reader.theme === t.id ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                        }}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  <div className="space-y-1">
                    <div className="text-[11px] text-secondary">意群分隔符样式</div>
                    <div className="grid grid-cols-4 gap-1">
                      {(
                        [
                          { id: 'slash', label: '/' },
                          { id: 'pipe', label: '|' },
                          { id: 'gap', label: '间距' },
                          { id: 'card', label: '微块' }
                        ] as const
                      ).map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() =>
                            updateReaderPref({ chunkDelimiterStyle: d.id, showChunkDelimiters: true })
                          }
                          className="py-1.5 rounded-lg text-xs font-medium border cursor-pointer"
                          style={{
                            borderColor:
                              reader.chunkDelimiterStyle === d.id
                                ? 'var(--accent-primary)'
                                : 'var(--border-subtle)',
                            backgroundColor:
                              reader.chunkDelimiterStyle === d.id
                                ? 'var(--accent-soft)'
                                : 'var(--bg-canvas)'
                          }}
                        >
                          {d.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'serif', label: '衬线' },
                        { id: 'sans', label: '无衬线' },
                        { id: 'mono', label: '等宽' }
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => updateReaderPref({ fontFamily: f.id })}
                        className="py-1.5 rounded-lg text-xs font-medium border cursor-pointer"
                        style={{
                          borderColor:
                            reader.fontFamily === f.id
                              ? 'var(--accent-primary)'
                              : 'var(--border-subtle)',
                          backgroundColor:
                            reader.fontFamily === f.id ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                        }}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-secondary">
                      <span>字号</span>
                      <span>{reader.fontSize}px</span>
                    </div>
                    <input
                      type="range"
                      min={15}
                      max={28}
                      value={reader.fontSize}
                      onChange={(e) => updateReaderPref({ fontSize: Number(e.target.value) })}
                      className="w-full accent-teal-700 cursor-pointer"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-secondary">
                      <span>行距</span>
                      <span>{reader.lineHeight.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={1.45}
                      max={2.3}
                      step={0.05}
                      value={reader.lineHeight}
                      onChange={(e) => updateReaderPref({ lineHeight: Number(e.target.value) })}
                      className="w-full accent-teal-700 cursor-pointer"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-secondary">
                      <span>朗读语速</span>
                      <span>{reader.speechRate.toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      min={0.65}
                      max={1.4}
                      step={0.05}
                      value={reader.speechRate}
                      onChange={(e) => updateReaderPref({ speechRate: Number(e.target.value) })}
                      className="w-full accent-teal-700 cursor-pointer"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Manual Chunking Mode Banner */}
      {chunkEditMode && (
        <div
          className="border-b px-4 py-2 text-center text-xs font-medium"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--accent-primary)'
          }}
        >
          已进入「手动划分意群模式」：点击正文中的任意句子即可展开词间分隔编辑器，自由划出你的意群并请 AI 点评！
        </div>
      )}

      {/* Restored Progress Toast */}
      {restoredNotice && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-30 pointer-events-none">
          <div
            className="px-4 py-2 rounded-full text-xs font-medium shadow-md border flex items-center gap-2"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--accent-primary)',
              color: 'var(--accent-primary)'
            }}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>{restoredNotice}</span>
          </div>
        </div>
      )}

      {/* Main Reading Canvas */}
      <main
        className="flex-1 w-full mx-auto px-5 sm:px-8 py-10 sm:py-14"
        style={{ maxWidth: `${reader.maxWidth}px` }}
      >
        {/* Chapter Title Header */}
        <div
          className="mb-10 pb-6 border-b space-y-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-muted">
            <span className="uppercase tracking-widest">
              Chapter {chapterIndex + 1} of {book.totalChapters} · {chapter.wordCount.toLocaleString()} words
            </span>
            <span className="inline-flex items-center gap-1">
              {saveState === 'saved' && (
                <Check className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />
              )}
              <span>
                段落 {Math.min(currentParagraph + 1, Math.max(paragraphs.length, 1))}/{paragraphs.length}
              </span>
            </span>
          </div>
          <h1 className="font-reading-serif text-2xl sm:text-3xl font-bold leading-snug tracking-tight">
            {chapter.title}
          </h1>
          <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-muted">
            <span>{book.author ? `by ${book.author}` : '点击任意单词自动识别整条词组 · 划选多词可解析自定义词组'}</span>
          </div>
        </div>

        {/* Optional Pre-Reading Chunk Warm-up Banner */}
        {reader.promptPreReadingWorkout &&
          !chapter.preReadingDone &&
          !warmupBannerDismissed && (
            <div
              className="mb-9 rounded-2xl p-5 border space-y-3.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)'
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      color: 'var(--accent-primary)'
                    }}
                  >
                    <Flame className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <div className="font-bold text-sm">
                      阅读前意群热身训练（可选 · 约 {warmupDuration} 分钟）
                    </div>
                    <p className="text-xs text-secondary leading-relaxed m-0">
                      先用 3 个迷你环节预热本章核心词组、手动划出代表长句意群，并用意群节奏视读（Chunk Pacer）进入直读状态。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setWarmupBannerDismissed(true)}
                  aria-label="收起提示"
                  className="p-1 text-muted hover:text-primary cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {warmupError && (
                <div className="text-xs text-red-600">{warmupError}</div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-muted">时长：</span>
                  {([2, 3, 5] as const).map((min) => (
                    <button
                      key={min}
                      type="button"
                      onClick={() => setWarmupDuration(min)}
                      className="px-2.5 py-1 rounded-lg border cursor-pointer font-medium"
                      style={{
                        borderColor:
                          warmupDuration === min ? 'var(--accent-primary)' : 'var(--border-subtle)',
                        backgroundColor:
                          warmupDuration === min ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                        color:
                          warmupDuration === min ? 'var(--accent-primary)' : 'var(--text-secondary)'
                      }}
                    >
                      {min} 分钟
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => updateReaderPref({ promptPreReadingWorkout: false })}
                    className="text-[11px] text-muted hover:text-primary cursor-pointer px-2 py-1"
                  >
                    不再自动提醒
                  </button>
                  <button
                    type="button"
                    disabled={skipWarmupMutation.isPending}
                    onClick={() => skipWarmupMutation.mutate()}
                    className="btn-secondary py-1.5 px-3 text-xs"
                  >
                    跳过，直接阅读
                  </button>
                  <button
                    type="button"
                    disabled={loadWarmupMutation.isPending}
                    onClick={() => loadWarmupMutation.mutate(warmupDuration)}
                    className="btn-primary py-1.5 px-3.5 text-xs"
                  >
                    {loadWarmupMutation.isPending ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>准备本章热身...</span>
                      </>
                    ) : (
                      <>
                        <Flame className="w-3.5 h-3.5" />
                        <span>开始 {warmupDuration} 分钟热身</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}

        {/* Paragraphs & Interactive Sentences */}
        <article
          onMouseUp={handleArticleMouseUp}
          className={`${fontClass} space-y-7`}
          style={{
            fontSize: `${reader.fontSize}px`,
            lineHeight: visualMode === 'gloss' ? Math.max(reader.lineHeight, 2.0) : reader.lineHeight
          }}
        >
          {paragraphs.map((para) => (
            <div
              key={para.paragraphIndex}
              data-paragraph-index={para.paragraphIndex}
              ref={(el) => {
                if (el) paragraphRefs.current.set(para.paragraphIndex, el);
                else paragraphRefs.current.delete(para.paragraphIndex);
              }}
              className="leading-relaxed"
            >
              {para.sentences.map((sent, sIdx) => {
                const activeChunks: SentenceChunk[] | null =
                  sent.activeChunkSource === 'user' && sent.userChunks
                    ? sent.userChunks
                    : sent.aiChunks;

                const isBeingEdited = chunkEditMode && editingSentenceId === sent.id;

                if (isBeingEdited) {
                  return (
                    <ManualChunkEditor
                      key={sent.id}
                      sentence={sent}
                      onSaved={refreshChapter}
                      onClose={() => setEditingSentenceId(null)}
                    />
                  );
                }

                const hasChunks = Boolean(activeChunks && activeChunks.length > 0);
                const showChunks = hasChunks && visualMode !== 'plain';

                return (
                  <span
                    key={sent.id}
                    className={`group/sent inline ${
                      chunkEditMode
                        ? 'rounded-lg px-1 py-0.5 hover:bg-teal-700/10 cursor-pointer'
                        : ''
                    }`}
                    onClick={
                      chunkEditMode
                        ? (e) => {
                            e.stopPropagation();
                            setEditingSentenceId(sent.id);
                          }
                        : undefined
                    }
                  >
                    {showChunks && activeChunks ? (
                      activeChunks.map((chunk, cIdx) => {
                        const isCard = reader.chunkDelimiterStyle === 'card';
                        const showGloss = visualMode === 'gloss' && chunk.gloss;

                        if (showGloss) {
                          return (
                            <span
                              key={cIdx}
                              className="inline-flex flex-col align-top mr-2 mb-2 rounded-lg px-1.5 py-0.5 transition-colors duration-150 hover:bg-teal-700/8"
                              style={
                                isCard
                                  ? {
                                      backgroundColor: 'var(--bg-surface)',
                                      border: '1px solid var(--border-subtle)'
                                    }
                                  : undefined
                              }
                            >
                              <span>
                                {renderTokensSpan(sent, chunk.start, chunk.end)}
                                {cIdx < activeChunks.length - 1 &&
                                  renderChunkDelimiter(reader.chunkDelimiterStyle)}
                              </span>
                              <span className="font-sans text-xs text-muted leading-tight mt-0.5 select-none">
                                {chunk.gloss}
                              </span>
                            </span>
                          );
                        }

                        return (
                          <span key={cIdx} className="inline">
                            <span
                              className={`transition-colors duration-150 rounded-md hover:bg-teal-700/8 ${
                                isCard ? 'px-1.5 py-0.5 border' : 'px-0.5'
                              }`}
                              style={
                                isCard
                                  ? {
                                      backgroundColor: 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)'
                                    }
                                  : undefined
                              }
                            >
                              {renderTokensSpan(sent, chunk.start, chunk.end)}
                            </span>
                            {cIdx < activeChunks.length - 1 &&
                              renderChunkDelimiter(reader.chunkDelimiterStyle)}
                          </span>
                        );
                      })
                    ) : (
                      <span>{renderTokensSpan(sent, 0, sent.tokens.length - 1)}</span>
                    )}

                    {/* Subtle inline Sentence Analysis button on hover */}
                    {!chunkEditMode && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setLookupTarget(null);
                          setDrawerSentenceId(sent.id);
                        }}
                        title="查看整句翻译、意群顺译与语法主干"
                        className="inline-flex items-center justify-center align-middle ml-1 px-1 py-0.5 rounded text-muted opacity-25 group-hover/sent:opacity-100 hover:text-primary hover:bg-black/5 cursor-pointer transition-opacity font-sans text-[11px]"
                      >
                        <BookOpenText className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {sent.activeChunkSource === 'user' && (
                      <span
                        className="inline-block align-super ml-0.5 text-[9px] font-sans font-bold px-1 rounded select-none"
                        style={{
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent-primary)'
                        }}
                        title="当前展示你的自定义意群切分"
                      >
                        自
                      </span>
                    )}

                    {sIdx < para.sentences.length - 1 ? ' ' : ''}
                  </span>
                );
              })}
            </div>
          ))}
        </article>

        {/* Serialized AI Novel Next-Chapter Continuation Card (at end of latest chapter) */}
        {!hasNext &&
          bookQuery.data?.sourceType === 'ai_novel' &&
          bookQuery.data?.storyBible && (
            <section
              className="mt-12 rounded-2xl p-6 border space-y-4"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)'
              }}
            >
              <div className="flex items-center gap-2.5">
                <div
                  className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                  style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
                >
                  <Wand2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold m-0">
                    已读至最新章 · AI 续写第 {book.totalChapters + 1} 章
                  </h3>
                  <p className="text-xs text-muted m-0">
                    自动承接 Story Bible 人物与前情摘要，按 {bookQuery.data.storyBible.cefrLevel} 水平续写并标注意群
                  </p>
                </div>
              </div>

              {bookQuery.data.storyBible.nextPlotHooks.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-secondary">
                    选择下一章剧情分支（也可自行输入）：
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {bookQuery.data.storyBible.nextPlotHooks.map((hook, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setNextDirectionHint(hook)}
                        className="text-xs px-3 py-1.5 rounded-full border cursor-pointer transition-colors"
                        style={{
                          borderColor:
                            nextDirectionHint === hook
                              ? 'var(--accent-primary)'
                              : 'var(--border-subtle)',
                          backgroundColor:
                            nextDirectionHint === hook
                              ? 'var(--accent-soft)'
                              : 'var(--bg-canvas)',
                          color:
                            nextDirectionHint === hook
                              ? 'var(--accent-primary)'
                              : 'var(--text-secondary)'
                        }}
                      >
                        {hook}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={nextDirectionHint}
                  onChange={(e) => setNextDirectionHint(e.target.value)}
                  placeholder="留空按大纲自然展开，或写下你想看到的剧情转折..."
                  className="input-editorial text-xs flex-1"
                />
                <button
                  type="button"
                  disabled={continueNovelMutation.isPending}
                  onClick={() => continueNovelMutation.mutate()}
                  className="btn-primary py-2 px-5 text-xs shrink-0"
                >
                  {continueNovelMutation.isPending ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>正在生成第 {book.totalChapters + 1} 章...</span>
                    </>
                  ) : (
                    <>
                      <Wand2 className="w-4 h-4" />
                      <span>AI 续写第 {book.totalChapters + 1} 章</span>
                    </>
                  )}
                </button>
              </div>

              {continueError && <div className="text-xs text-red-600">{continueError}</div>}
            </section>
          )}

        {/* Bottom Chapter Navigation */}
        <nav
          className="mt-14 pt-8 border-t flex items-center justify-between gap-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <button
            type="button"
            disabled={!hasPrev}
            onClick={() => goToChapter(chapterIndex - 1)}
            className="btn-secondary"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>上一章</span>
          </button>

          <button
            type="button"
            onClick={() => setTocOpen(true)}
            className="text-xs text-muted hover:text-primary cursor-pointer"
          >
            共 {book.totalChapters} 章 · 查看目录
          </button>

          <button
            type="button"
            disabled={!hasNext}
            onClick={() => goToChapter(chapterIndex + 1)}
            className="btn-primary"
          >
            <span>下一章</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </nav>
      </main>

      {/* Custom Multi-Word Selection Floating Pill */}
      {customSelHint && !lookupTarget && (
        <div
          className="fixed z-50"
          style={{
            left: `${Math.max(16, customSelHint.rect.left + customSelHint.rect.width / 2 - 72)}px`,
            top: `${Math.max(12, customSelHint.rect.top - 42)}px`
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              window.getSelection()?.removeAllRanges();
              setLookupTarget({
                sentence: customSelHint.sentence,
                tokenIndex: customSelHint.spanStart,
                spanStart: customSelHint.spanStart,
                spanEnd: customSelHint.spanEnd,
                anchorRect: customSelHint.rect
              });
              setCustomSelHint(null);
            }}
            className="btn-primary py-1.5 px-3 text-xs shadow-lg"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>解析所选词组</span>
          </button>
        </div>
      )}

      {/* Phrase-First Interactive Popover */}
      {lookupTarget && (
        <PhrasePopover
          target={lookupTarget}
          bookId={bookId}
          chapterId={chapter.id}
          onSpeak={speakText}
          onClose={() => setLookupTarget(null)}
          onOpenSentenceDrawer={(sent) => setDrawerSentenceId(sent.id)}
          onSentenceUpdated={refreshChapter}
        />
      )}

      {/* Sentence Deep Analysis Side Drawer */}
      {drawerSentence && (
        <SentenceDrawer
          sentence={drawerSentence}
          bookId={bookId}
          chapterId={chapter.id}
          onSpeak={speakText}
          onClose={() => setDrawerSentenceId(null)}
          onEnterManualChunking={(sentId) => {
            setChunkEditMode(true);
            setEditingSentenceId(sentId);
          }}
          onSentenceAnalyzed={refreshChapter}
        />
      )}

      {/* Pre-Reading Chunk Workout Modal */}
      {warmupPlan && (
        <ChunkWorkoutModal
          plan={warmupPlan}
          onClose={() => {
            setWarmupPlan(null);
            refreshChapter();
          }}
        />
      )}

      {/* TOC Drawer */}
      {tocOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex"
          onClick={() => setTocOpen(false)}
        >
          <aside
            className="w-80 max-w-[85vw] h-full border-r flex flex-col shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-4 border-b flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="min-w-0">
                <div className="font-bold text-sm truncate">{book.title}</div>
                <div className="text-[11px] text-muted">共 {chapters.length} 章</div>
              </div>
              <button
                type="button"
                onClick={() => setTocOpen(false)}
                className="p-1.5 rounded-lg text-muted hover:text-primary cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-1">
              {chapters.map((ch) => {
                const active = ch.chapterIndex === chapterIndex;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => goToChapter(ch.chapterIndex)}
                    className="w-full text-left px-3.5 py-2.5 rounded-xl transition-colors cursor-pointer"
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--accent-soft)',
                            color: 'var(--accent-primary)'
                          }
                        : undefined
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium line-clamp-1">{ch.title}</span>
                      {ch.analysisStatus === 'done' && (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      )}
                    </div>
                    <div className="text-[11px] opacity-70 mt-0.5 flex items-center justify-between">
                      <span>{ch.wordCount.toLocaleString()} 词 · {ch.sentenceCount} 句</span>
                      {ch.progressParagraph > 0 && (
                        <span>读至第 {ch.progressParagraph + 1} 段</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
