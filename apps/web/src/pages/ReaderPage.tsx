import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_READER_SETTINGS,
  DEFAULT_TTS_SETTINGS,
  TTS_ACCENT_OPTIONS,
  TTS_VOICE_CATALOG,
  needsSpaceBetweenTokens,
  type ActivePreprocessMode,
  type AppSettingsPublic,
  type ChapterContent,
  type ReaderSettings,
  type ReaderTheme,
  type SentenceChunk,
  type SentenceRecord,
  type TtsSettingsPublic,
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
  Wand2,
  Volume2,
  Square,
  Headphones,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Download,
  MoreHorizontal
} from 'lucide-react';
import { api } from '../lib/api';
import {
  describeTtsProvider,
  describeTtsVoice,
  ttsPlayer,
  ttsSettingsToUpdatePayload,
  useTtsPlayer
} from '../lib/tts';
import { usePreprocessEvents } from '../hooks/usePreprocessEvents';
import { useOverlayLayer } from '../hooks/useOverlayLayer';
import { useThemeStore } from '../store/theme';
import { PhrasePopover, type ActiveLookupTarget } from '../components/PhrasePopover';
import { SentenceDrawer } from '../components/SentenceDrawer';
import { ManualChunkEditor } from '../components/ManualChunkEditor';
import { ChunkWorkoutModal } from '../components/ChunkWorkoutModal';
import { WebAiBridgeModal, type WebAiBridgeTarget } from '../components/WebAiBridgeModal';

type ReadingVisualMode = 'plain' | 'chunks' | 'gloss';
type HeaderMenuKey = 'audio' | 'pp' | 'typo' | 'more';

const READER_SPEED_OPTIONS = [0.75, 0.9, 0.95, 1, 1.1, 1.25, 1.5] as const;

function isPunctuationToken(token: string): boolean {
  return /^[\p{P}\p{S}]+$/u.test(token);
}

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
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { setTheme } = useThemeStore();
  usePreprocessEvents(true);

  const [tocOpen, setTocOpen] = useState(false);
  const [openHeaderMenu, setOpenHeaderMenu] = useState<HeaderMenuKey | null>(null);
  const [ppError, setPpError] = useState<string | null>(null);
  const [lastPpMode, setLastPpMode] = useState<ActivePreprocessMode>('standard');
  const [webAiTarget, setWebAiTarget] = useState<WebAiBridgeTarget | null>(null);
  const [reader, setReader] = useState<ReaderSettings>(DEFAULT_READER_SETTINGS);
  const [ttsDraft, setTtsDraft] = useState<TtsSettingsPublic>(DEFAULT_TTS_SETTINGS);
  const tts = useTtsPlayer();

  const [lookupTarget, setLookupTarget] = useState<ActiveLookupTarget | null>(null);
  const [drawerSentenceId, setDrawerSentenceId] = useState<string | null>(null);
  const [chunkEditMode, setChunkEditMode] = useState(false);
  const [editingSentenceId, setEditingSentenceId] = useState<string | null>(null);
  const [hoveredPhraseKey, setHoveredPhraseKey] = useState<string | null>(null);
  const [customSelHint, setCustomSelHint] = useState<CustomSelectionHint | null>(null);

  const [warmupPlan, setWarmupPlan] = useState<WorkoutPlan | null>(null);
  const [warmupDuration, setWarmupDuration] = useState<2 | 3 | 5>(3);
  const [warmupBannerDismissed, setWarmupBannerDismissed] = useState(false);
  const [warmupError, setWarmupError] = useState<string | null>(null);

  const [nextDirectionHint, setNextDirectionHint] = useState('');
  const [continueAutoTts, setContinueAutoTts] = useState(false);
  const continueAutoTtsTouchedRef = useRef(false);
  const [continueError, setContinueError] = useState<string | null>(null);

  const [currentParagraph, setCurrentParagraph] = useState(0);
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  const paragraphRefs = useRef<Map<number, HTMLElement>>(new Map());
  const restoredForChapterRef = useRef<string | null>(null);
  const lastSavedRef = useRef<string | null>(null);
  const activeChapterKeyRef = useRef(`${bookId}:${chapterIndex}`);
  activeChapterKeyRef.current = `${bookId}:${chapterIndex}`;
  const saveTimerRef = useRef<number | null>(null);
  const readerSaveTimerRef = useRef<number | null>(null);
  const ttsSaveTimerRef = useRef<number | null>(null);
  const touchSelTimerRef = useRef<number | null>(null);
  const headerMenuRefs = useRef<Partial<Record<HeaderMenuKey, HTMLDivElement | null>>>({});
  const autoPrefetchedRef = useRef<Set<string>>(new Set());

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
    queryFn: () => api.listPreprocessJobs(),
    refetchInterval: (query) => {
      const list = query.state.data?.jobs ?? [];
      return list.some((j) => j.status === 'running' || j.status === 'queued') ? 3000 : false;
    }
  });

  const savedTts = settingsQuery.data?.tts ?? DEFAULT_TTS_SETTINGS;

  const ttsStatusQuery = useQuery({
    queryKey: [
      'tts-chapter-status',
      bookId,
      chapterIndex,
      savedTts.provider,
      savedTts.fishModel,
      savedTts.fishVoiceId,
      savedTts.fishLatency,
      savedTts.voice,
      savedTts.accent,
      savedTts.responseFormat
    ],
    queryFn: () => api.getChapterTtsStatus(bookId, chapterIndex),
    enabled: Boolean(bookId && chapterQuery.data),
    refetchInterval: (q) => (q.state.data?.activeJob?.status === 'running' ? 1800 : false)
  });

  const startTtsPrefetchMutation = useMutation({
    mutationFn: () => api.startChapterTtsPrefetch(bookId, chapterIndex),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tts-chapter-status', bookId, chapterIndex] });
    }
  });
  const resetTtsPrefetchRef = useRef(startTtsPrefetchMutation.reset);
  resetTtsPrefetchRef.current = startTtsPrefetchMutation.reset;

  const cancelTtsPrefetchMutation = useMutation({
    mutationFn: (jobId: string) => api.cancelTtsPrefetchJob(jobId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tts-chapter-status', bookId, chapterIndex] });
    }
  });

  const saveReaderMutation = useMutation({
    mutationFn: api.updateReaderSettings,
    onSuccess: (saved) => {
      queryClient.setQueryData<typeof settingsQuery.data>(['settings'], (prev) =>
        prev ? { ...prev, reader: saved } : prev
      );
    }
  });

  const saveTtsMutation = useMutation({
    mutationFn: api.updateTtsSettings,
    onSuccess: (updated) => {
      queryClient.setQueryData(['settings'], updated);
      queryClient.invalidateQueries({ queryKey: ['tts-chapter-status', bookId, chapterIndex] });
    }
  });

  const startChapterPreprocessMutation = useMutation({
    mutationFn: (mode: ActivePreprocessMode) =>
      api.startPreprocessJob({
        bookId,
        mode,
        scope: 'chapters',
        chapterIndices: [chapterIndex],
        firstN: 1
      }),
    onMutate: (mode) => {
      setLastPpMode(mode);
      setPpError(null);
    },
    onSuccess: () => {
      setPpError(null);
      setOpenHeaderMenu(null);
      queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] });
    },
    onError: (err) => {
      setPpError(err instanceof Error ? err.message : '启动本章预处理失败');
    }
  });

  const loadWarmupMutation = useMutation({
    mutationFn: (vars: { duration: 2 | 3 | 5; bookId: string; chapterIndex: number }) =>
      api.getPreReadingWorkout(vars.bookId, vars.chapterIndex, vars.duration),
    onSuccess: (res, vars) => {
      if (`${vars.bookId}:${vars.chapterIndex}` !== activeChapterKeyRef.current) return;
      setWarmupError(null);
      setWarmupPlan(res.plan);
    },
    onError: (err, vars) => {
      if (`${vars.bookId}:${vars.chapterIndex}` !== activeChapterKeyRef.current) return;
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
    mutationFn: (vars: {
      bookId: string;
      chapterIndex: number;
      directionHint: string;
      autoPrefetchTts: boolean;
    }) =>
      api.continueStudioNovel(vars.bookId, {
        directionHint: vars.directionHint,
        annotateChunks: true,
        autoPrefetchTts: vars.autoPrefetchTts
      }),
    onSuccess: (res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['book', vars.bookId] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
      if (`${vars.bookId}:${vars.chapterIndex}` !== activeChapterKeyRef.current) return;
      setContinueError(null);
      setNextDirectionHint('');
      navigate(`/read/${vars.bookId}/${res.newChapterIndex}`);
    },
    onError: (err, vars) => {
      if (`${vars.bookId}:${vars.chapterIndex}` !== activeChapterKeyRef.current) return;
      setContinueError(err instanceof Error ? err.message : '续写下一章失败');
    }
  });

  useEffect(() => {
    if (
      settingsQuery.data?.reader &&
      readerSaveTimerRef.current === null &&
      !saveReaderMutation.isPending
    ) {
      setReader(settingsQuery.data.reader);
      setTheme(settingsQuery.data.reader.theme);
    }
    if (
      settingsQuery.data?.tts &&
      ttsSaveTimerRef.current === null &&
      !saveTtsMutation.isPending
    ) {
      setTtsDraft(settingsQuery.data.tts);
    }
    if (settingsQuery.data?.tts && !continueAutoTtsTouchedRef.current) {
      setContinueAutoTts(
        Boolean(
          settingsQuery.data.tts.autoPrefetchAfterAiWrite ||
            settingsQuery.data.tts.autoPrefetchChapter
        )
      );
    }
  }, [settingsQuery.data, setTheme, saveReaderMutation.isPending, saveTtsMutation.isPending]);

  const ttsDraftRef = useRef<TtsSettingsPublic>(ttsDraft);
  ttsDraftRef.current = ttsDraft;

  const updateTtsPref = useCallback(
    (patch: Partial<TtsSettingsPublic>) => {
      const next = { ...ttsDraftRef.current, ...patch };
      ttsDraftRef.current = next;
      setTtsDraft(next);
      ttsPlayer.updateQueueSettings(next);
      if (ttsSaveTimerRef.current) {
        window.clearTimeout(ttsSaveTimerRef.current);
      }
      ttsSaveTimerRef.current = window.setTimeout(() => {
        ttsSaveTimerRef.current = null;
        saveTtsMutation.mutate(ttsSettingsToUpdatePayload(next));
      }, 500);
    },
    [saveTtsMutation.mutate]
  );

  const visualMode: ReadingVisualMode = !reader.showChunkDelimiters
    ? 'plain'
    : reader.showChunkGloss
      ? 'gloss'
      : 'chunks';

  const readerRef = useRef<ReaderSettings>(reader);
  readerRef.current = reader;

  const updateReaderPref = useCallback(
    (patch: Partial<ReaderSettings>) => {
      const next = { ...readerRef.current, ...patch };
      readerRef.current = next;
      setReader(next);
      if (patch.theme) {
        setTheme(patch.theme);
      }
      if (readerSaveTimerRef.current) {
        window.clearTimeout(readerSaveTimerRef.current);
      }
      readerSaveTimerRef.current = window.setTimeout(() => {
        readerSaveTimerRef.current = null;
        saveReaderMutation.mutate(next);
      }, 450);
    },
    [saveReaderMutation.mutate, setTheme]
  );

  useEffect(() => {
    const status = ttsStatusQuery.data;
    if (!savedTts.autoPrefetchChapter) return;
    if (!status || !status.supported || status.missingSentences <= 0 || status.activeJob) return;
    if (startTtsPrefetchMutation.isPending) return;
    const key = [
      bookId,
      chapterIndex,
      savedTts.provider,
      savedTts.fishModel,
      savedTts.fishVoiceId,
      savedTts.fishLatency,
      savedTts.voice,
      savedTts.accent,
      savedTts.responseFormat
    ].join(':');
    if (autoPrefetchedRef.current.has(key)) return;
    autoPrefetchedRef.current.add(key);
    startTtsPrefetchMutation.mutate();
  }, [
    bookId,
    chapterIndex,
    savedTts.autoPrefetchChapter,
    savedTts.provider,
    savedTts.fishModel,
    savedTts.fishVoiceId,
    savedTts.fishLatency,
    savedTts.voice,
    savedTts.accent,
    savedTts.responseFormat,
    ttsStatusQuery.data,
    startTtsPrefetchMutation.isPending,
    startTtsPrefetchMutation.mutate
  ]);

  useOverlayLayer(Boolean(customSelHint && !lookupTarget), () => setCustomSelHint(null));
  useOverlayLayer(openHeaderMenu !== null, () => setOpenHeaderMenu(null));
  useOverlayLayer(tocOpen, () => setTocOpen(false), { lockScroll: true });

  useEffect(() => {
    if (!openHeaderMenu) return;
    const handlePointerDown = (e: PointerEvent) => {
      const activeEl = headerMenuRefs.current[openHeaderMenu];
      if (activeEl && e.target instanceof Node && activeEl.contains(e.target)) {
        return;
      }
      setOpenHeaderMenu(null);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [openHeaderMenu]);

  const setVisualMode = (mode: ReadingVisualMode) => {
    if (mode === 'plain') {
      updateReaderPref({ showChunkDelimiters: false, showChunkGloss: false });
    } else if (mode === 'chunks') {
      updateReaderPref({ showChunkDelimiters: true, showChunkGloss: false });
    } else {
      updateReaderPref({ showChunkDelimiters: true, showChunkGloss: true });
    }
  };

  const pendingProgressRef = useRef<{ bookId: string; chapterIndex: number; paraIdx: number } | null>(null);
  const isRestoringScrollRef = useRef(false);

  const persistProgress = useCallback(
    (paraIdx: number) => {
      if (!bookId) return;
      const chapterKey = `${bookId}:${chapterIndex}`;
      const progressKey = `${chapterKey}:${paraIdx}`;
      if (lastSavedRef.current === progressKey) {
        return;
      }

      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }

      pendingProgressRef.current = { bookId, chapterIndex, paraIdx };
      setSaveState('saving');
      saveTimerRef.current = window.setTimeout(async () => {
        saveTimerRef.current = null;
        pendingProgressRef.current = null;
        try {
          await api.saveReadingProgress(bookId, chapterIndex, paraIdx);
          lastSavedRef.current = progressKey;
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
    setPpError(null);
    setRestoredNotice(null);
    setChunkEditMode(false);
    setWebAiTarget(null);
    setNextDirectionHint('');
    setContinueError(null);
    setOpenHeaderMenu(null);
    setTocOpen(false);
    resetTtsPrefetchRef.current();
    tts.stop();

    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const pending = pendingProgressRef.current;
      if (pending) {
        pendingProgressRef.current = null;
        lastSavedRef.current = `${pending.bookId}:${pending.chapterIndex}:${pending.paraIdx}`;
        queryClient.setQueryData<ChapterContent | undefined>(
          ['chapter', pending.bookId, pending.chapterIndex],
          (old) =>
            old
              ? { ...old, chapter: { ...old.chapter, progressParagraph: pending.paraIdx } }
              : old
        );
        void api
          .saveReadingProgress(pending.bookId, pending.chapterIndex, pending.paraIdx)
          .then(() => {
            queryClient.invalidateQueries({ queryKey: ['books'] });
            queryClient.invalidateQueries({ queryKey: ['book', pending.bookId] });
          })
          .catch(() => undefined);
      }
    };
  }, [bookId, chapterIndex, tts.stop, queryClient]);

  useEffect(() => {
    const data = chapterQuery.data;
    if (!data) return;
    const chapterKey = `${bookId}:${chapterIndex}`;
    if (restoredForChapterRef.current === chapterKey) return;
    restoredForChapterRef.current = chapterKey;

    const savedPara = data.chapter.progressParagraph;
    setCurrentParagraph(savedPara);

    if (savedPara > 0) {
      isRestoringScrollRef.current = true;
      window.requestAnimationFrame(() => {
        const el = paragraphRefs.current.get(savedPara);
        if (el) {
          el.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'center' });
          setRestoredNotice(`已恢复至上次阅读位置（第 ${savedPara + 1} 段）`);
          window.setTimeout(() => setRestoredNotice(null), 3200);
        }
        window.setTimeout(() => {
          isRestoringScrollRef.current = false;
        }, 120);
      });
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, [bookId, chapterIndex, chapterQuery.data]);

  useEffect(() => {
    const data = chapterQuery.data;
    if (!data || data.paragraphs.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (isRestoringScrollRef.current) return;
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
  }, [bookId, chapterIndex, chapterQuery.data, persistProgress]);

  useEffect(() => {
    return () => {
      activeChapterKeyRef.current = '';
      if (readerSaveTimerRef.current) {
        window.clearTimeout(readerSaveTimerRef.current);
        readerSaveTimerRef.current = null;
        void api
          .updateReaderSettings(readerRef.current)
          .then((saved) => {
            queryClient.setQueryData<AppSettingsPublic | undefined>(['settings'], (old) =>
              old ? { ...old, reader: saved } : old
            );
            queryClient.invalidateQueries({ queryKey: ['settings'] });
          })
          .catch(() => undefined);
      }
      if (ttsSaveTimerRef.current) {
        window.clearTimeout(ttsSaveTimerRef.current);
        ttsSaveTimerRef.current = null;
        void api
          .updateTtsSettings(ttsSettingsToUpdatePayload(ttsDraftRef.current))
          .then((updated) => {
            queryClient.setQueryData(['settings'], updated);
          })
          .catch(() => undefined);
      }
      if (touchSelTimerRef.current) {
        window.clearTimeout(touchSelTimerRef.current);
        touchSelTimerRef.current = null;
      }
      tts.stop();
    };
  }, [tts.stop, queryClient]);

  const refreshChapter = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['chapter', bookId, chapterIndex] });
    queryClient.invalidateQueries({ queryKey: ['book', bookId] });
    queryClient.invalidateQueries({ queryKey: ['books'] });
  }, [queryClient, bookId, chapterIndex]);

  const openChapterWebAi = useCallback(
    (initialMode: ActivePreprocessMode = 'standard') => {
      setOpenHeaderMenu(null);
      setPpError(null);
      setWebAiTarget({
        type: 'chapter_preprocess',
        bookId,
        chapterIndex,
        initialMode,
        onImported: refreshChapter
      });
    },
    [bookId, chapterIndex, refreshChapter]
  );

  useEffect(() => {
    if (!chapterQuery.data || searchParams.get('webAi') !== '1') return;
    openChapterWebAi('standard');
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('webAi');
    setSearchParams(nextParams, { replace: true });
  }, [chapterQuery.data, searchParams, setSearchParams, openChapterWebAi]);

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

  const prevJobProgressRef = useRef<string | null>(null);
  useEffect(() => {
    const sig = activeBookJob ? `${activeBookJob.id}:${activeBookJob.processedUnits}` : null;
    if (prevJobProgressRef.current !== null && prevJobProgressRef.current !== sig) {
      refreshChapter();
    }
    prevJobProgressRef.current = sig;
  }, [activeBookJob, refreshChapter]);

  const speakText = useCallback(
    (text: string, id?: string) => {
      tts.speak(text, {
        id: id ?? text,
        toggle: true,
        settingsOverride: ttsDraftRef.current
      });
    },
    [tts.speak]
  );

  const chapterSentences = useMemo(() => {
    const list: Array<{ id: string; text: string; paragraphIndex: number }> = [];
    for (const para of chapterQuery.data?.paragraphs ?? []) {
      for (const s of para.sentences) {
        list.push({ id: s.id, text: s.text, paragraphIndex: para.paragraphIndex });
      }
    }
    return list;
  }, [chapterQuery.data]);

  const isReadingAloud = tts.state.queue !== null;
  const readingSentenceId =
    tts.state.status !== 'idle' && tts.state.activeId?.startsWith('sent:')
      ? tts.state.activeId.slice(5)
      : null;

  const startReadAloud = useCallback(
    (fromSentenceId?: string) => {
      if (chapterSentences.length === 0) return;
      let startIndex = fromSentenceId
        ? chapterSentences.findIndex((s) => s.id === fromSentenceId)
        : chapterSentences.findIndex((s) => s.paragraphIndex >= currentParagraph);
      if (startIndex < 0) startIndex = 0;
      tts.playQueue(
        chapterSentences.map((s) => ({ id: `sent:${s.id}`, text: s.text })),
        {
          label: chapterQuery.data?.chapter.title || '本章',
          startIndex,
          settings: ttsDraftRef.current
        }
      );
    },
    [chapterSentences, currentParagraph, chapterQuery.data, tts.playQueue]
  );

  useEffect(() => {
    if (!isReadingAloud || !readingSentenceId) return;
    const el = document.querySelector<HTMLElement>(`[data-sent-wrap="${readingSentenceId}"]`);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.top < 90 || rect.bottom > window.innerHeight - 150) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [isReadingAloud, readingSentenceId]);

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

  const handleArticleTouchEnd = useCallback(() => {
    if (touchSelTimerRef.current) {
      window.clearTimeout(touchSelTimerRef.current);
    }
    touchSelTimerRef.current = window.setTimeout(() => {
      touchSelTimerRef.current = null;
      handleArticleMouseUp();
    }, 30);
  }, [handleArticleMouseUp]);

  const handleTokenClick = (
    e: React.MouseEvent<HTMLSpanElement>,
    sentence: SentenceRecord,
    tokenIdx: number
  ) => {
    e.stopPropagation();
    setOpenHeaderMenu(null);
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 1) {
      return;
    }

    if (chunkEditMode) {
      setEditingSentenceId(sentence.id);
      return;
    }

    const token = sentence.tokens[tokenIdx] ?? '';
    if (isPunctuationToken(token)) {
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
      const isPunct = isPunctuationToken(token);

      const joinsPrev = Boolean(phrase && i > phrase.start && i > start);
      const joinsNext = Boolean(phrase && i < phrase.end && i < end);
      const tokenBg = isActiveLookup
        ? 'var(--accent-soft)'
        : isPhraseHovered
          ? 'rgba(217, 119, 6, 0.26)'
          : phrase
            ? 'var(--phrase-bg)'
            : undefined;
      const radius = phrase
        ? `${joinsPrev ? 0 : 4}px ${joinsNext ? 0 : 4}px ${joinsNext ? 0 : 4}px ${joinsPrev ? 0 : 4}px`
        : '4px';

      nodes.push(
        <span key={i}>
          {spaceBefore &&
            (joinsPrev ? (
              <span
                className="border-b"
                style={{ backgroundColor: tokenBg, borderColor: 'var(--phrase-border)' }}
              >
                {' '}
              </span>
            ) : (
              ' '
            ))}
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
            className={`transition-colors duration-100 ${
              isPunct ? '' : 'cursor-pointer hover:bg-teal-700/12'
            } ${phrase ? 'border-b' : ''} ${phrase && !joinsPrev ? 'pl-0.5' : ''} ${
              phrase && !joinsNext ? 'pr-0.5' : ''
            }`}
            style={{
              backgroundColor: tokenBg,
              borderColor: phrase ? 'var(--phrase-border)' : undefined,
              borderRadius: radius
            }}
          >
            {token}
          </span>
        </span>
      );
    }
    return nodes;
  };

  const ttsStatus = ttsStatusQuery.data;
  const prefetchJob = ttsStatus?.activeJob ?? null;
  const isPrefetchRunning = prefetchJob?.status === 'running';
  const isAudioReady = Boolean(
    ttsStatus?.supported &&
      ttsStatus.totalSentences > 0 &&
      ttsStatus.missingSentences === 0
  );
  const progressPct =
    prefetchJob && prefetchJob.totalSentences > 0
      ? Math.min(
          100,
          Math.round((prefetchJob.completedSentences / prefetchJob.totalSentences) * 100)
        )
      : 0;
  const prefetchError =
    (prefetchJob?.status === 'failed' && prefetchJob.errorMessage) ||
    (startTtsPrefetchMutation.isError
      ? startTtsPrefetchMutation.error instanceof Error
        ? startTtsPrefetchMutation.error.message
        : '启动章节音频预合成失败'
      : null);
  const hasBackgroundActivity = isPrefetchRunning || Boolean(activeBookJob);
  const hasBottomFloatingBar =
    isReadingAloud ||
    tts.state.status !== 'idle' ||
    Boolean(tts.state.notice) ||
    Boolean(tts.state.error);

  const audioPanelContent = (
    <div className="space-y-3">
      <div
        className="rounded-xl p-2.5 border flex items-center justify-between gap-2 text-[11px]"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)'
        }}
      >
        <span className="text-secondary truncate">
          {describeTtsProvider(ttsDraft)} · {describeTtsVoice(ttsDraft)}
        </span>
        {ttsStatus?.supported && (
          <span
            className="inline-flex items-center gap-1 font-semibold shrink-0"
            style={{ color: 'var(--accent-primary)' }}
          >
            {isAudioReady ? (
              <>
                <CheckCircle2 className="w-3 h-3" />
                <span>已就绪</span>
              </>
            ) : (
              <span>
                音频 {ttsStatus.cachedSentences}/{ttsStatus.totalSentences}
              </span>
            )}
          </span>
        )}
      </div>

      {ttsStatusQuery.isLoading ? (
        <div className="flex items-center gap-2 text-xs text-secondary py-1">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在检查本章音频缓存...</span>
        </div>
      ) : isPrefetchRunning && prefetchJob ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-primary">
              合成中 {prefetchJob.completedSentences}/{prefetchJob.totalSentences}
            </span>
            <span className="text-[11px] text-muted">{progressPct}%</span>
          </div>
          <div
            className="h-1.5 rounded-full overflow-hidden"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${progressPct}%`,
                backgroundColor: 'var(--accent-primary)'
              }}
            />
          </div>
          {prefetchJob.failedSentences > 0 && (
            <div className="text-[11px] text-[color:var(--tone-warn)]">
              已有 {prefetchJob.failedSentences} 句合成失败
            </div>
          )}
          <button
            type="button"
            disabled={cancelTtsPrefetchMutation.isPending}
            onClick={() => cancelTtsPrefetchMutation.mutate(prefetchJob.id)}
            className="btn-secondary w-full py-1.5 text-xs"
          >
            {cancelTtsPrefetchMutation.isPending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <X className="w-3.5 h-3.5" />
            )}
            <span>取消</span>
          </button>
        </div>
      ) : ttsStatus && !ttsStatus.supported ? (
        <div className="space-y-2">
          <button type="button" disabled className="btn-secondary w-full py-1.5 text-xs">
            <Download className="w-3.5 h-3.5" />
            <span>预合成整章音频</span>
          </button>
          <p className="text-[11px] text-muted leading-relaxed m-0">
            {ttsStatus.reason || '当前朗读引擎不支持后台预合成。'}
          </p>
          <Link
            to="/settings"
            onClick={() => setOpenHeaderMenu(null)}
            className="inline-block text-[11px] font-medium no-underline hover:underline"
            style={{ color: 'var(--accent-primary)' }}
          >
            前往系统设置切换在线 TTS →
          </Link>
        </div>
      ) : isAudioReady ? (
        <div
          className="rounded-xl p-2.5 text-xs flex items-center gap-2"
          style={{
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent-primary)'
          }}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>
            本章 {ttsStatus?.totalSentences ?? 0} 句音频已全部缓存，点击「朗读」即刻秒播。
          </span>
        </div>
      ) : ttsStatus && ttsStatus.missingSentences > 0 ? (
        <div className="space-y-2">
          <p className="text-[11px] text-muted leading-relaxed m-0">
            按 1.0x 语速一次性后台预合成整章，播放时本地实时变速不重复计费。
          </p>
          <button
            type="button"
            disabled={startTtsPrefetchMutation.isPending}
            onClick={() => startTtsPrefetchMutation.mutate()}
            className="btn-primary w-full py-1.5 text-xs"
          >
            {startTtsPrefetchMutation.isPending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>预合成整章音频（待合成 {ttsStatus.missingSentences} 句）</span>
          </button>
        </div>
      ) : null}

      {prefetchError && (
        <div className="text-[11px] text-red-600 bg-red-500/10 border border-red-500/20 rounded-xl p-2.5 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span className="leading-snug break-words">{prefetchError}</span>
        </div>
      )}
    </div>
  );

  const preprocessPanelContent = (
    <div className="space-y-2.5">
      {activeBookJob ? (
        <div
          className="rounded-xl p-3 border space-y-2 text-xs"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--accent-primary)',
            color: 'var(--accent-primary)'
          }}
        >
          <div className="flex items-center justify-between font-semibold">
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>正在预处理本章...</span>
            </span>
            <span>{activeBookJob.progressPct}%</span>
          </div>
          <div
            className="h-1.5 rounded-full overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)' }}
          >
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${activeBookJob.progressPct}%`,
                backgroundColor: 'var(--accent-primary)'
              }}
            />
          </div>
        </div>
      ) : (
        <>
          <p className="text-[11px] text-muted m-0 leading-relaxed">
            预处理完成后，点击任意单词将自动命中整体词组并秒开释义。
          </p>
          {ppError && (
            <div className="rounded-xl p-2.5 border border-red-500/30 bg-red-500/10 space-y-2 text-xs">
              <div className="text-red-600 flex items-start gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span className="leading-snug break-words">{ppError}</span>
              </div>
              <button
                type="button"
                onClick={() => openChapterWebAi(lastPpMode)}
                className="btn-secondary w-full py-1.5 px-2.5 text-[11px]"
              >
                <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                <span>改用网页 AI 免 Key 协作</span>
              </button>
            </div>
          )}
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

          <div className="pt-2.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              onClick={() => openChapterWebAi('standard')}
              className="w-full text-left rounded-xl p-2.5 border cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-primary)'
              }}
            >
              <div
                className="text-xs font-bold flex items-center gap-1.5"
                style={{ color: 'var(--accent-primary)' }}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>网页 AI 协作（免 Key 复制回填）</span>
              </div>
              <div className="text-[11px] text-secondary mt-0.5 leading-snug">
                复制提示词去 Gemini / ChatGPT，粘贴结果即刻生效
              </div>
            </button>
          </div>
        </>
      )}
    </div>
  );

  return (
    <div
      className="min-h-screen flex flex-col"
      onClick={() => {
        setLookupTarget(null);
        setCustomSelHint(null);
        setOpenHeaderMenu(null);
      }}
    >
      <header
        className="sticky top-0 z-40 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
          borderColor: 'var(--border-subtle)'
        }}
      >
        <div className="max-w-5xl mx-auto px-2.5 sm:px-4 h-14 flex items-center justify-between gap-1.5">
          <div className="shrink-0 flex items-center gap-1 min-w-0 lg:shrink">
            <Link
              to="/"
              aria-label="返回书架"
              onClick={() => setOpenHeaderMenu(null)}
              className="min-w-9 min-h-9 inline-flex items-center justify-center gap-1 px-2 rounded-lg text-xs font-medium text-secondary hover:text-primary hover:bg-black/5 no-underline shrink-0 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden md:inline">书架</span>
            </Link>

            <button
              type="button"
              aria-label="章节目录"
              onClick={() => {
                setOpenHeaderMenu(null);
                setTocOpen(true);
              }}
              className="min-w-9 min-h-9 inline-flex items-center justify-center gap-1 px-2 rounded-lg text-xs font-medium text-secondary hover:text-primary hover:bg-black/5 cursor-pointer shrink-0 transition-colors"
            >
              <List className="w-4 h-4" />
              <span className="hidden md:inline">目录</span>
            </button>

            <div
              className="h-4 w-px mx-1 hidden lg:block shrink-0"
              style={{ backgroundColor: 'var(--border-subtle)' }}
            />

            <div className="hidden lg:block min-w-0 max-w-[16rem]">
              <div className="text-xs font-semibold truncate">{book.title}</div>
              <div className="text-[11px] text-muted truncate">
                {chapter.title} · {chapterIndex + 1}/{book.totalChapters}
              </div>
            </div>
          </div>

          <div className="shrink-0">
            <div
              className="inline-flex p-0.5 rounded-lg border text-xs font-medium"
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
                  onClick={() => {
                    setOpenHeaderMenu(null);
                    setVisualMode(m.id);
                  }}
                  className="px-2 sm:px-3 py-1 rounded-md text-xs whitespace-nowrap min-h-8 cursor-pointer transition-colors"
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
          </div>

          <div className="shrink-0 flex items-center gap-1">
            <button
              type="button"
              aria-label={isReadingAloud ? '停止朗读' : '朗读本章'}
              onClick={() => {
                setOpenHeaderMenu(null);
                if (isReadingAloud) tts.stop();
                else startReadAloud();
              }}
              className="min-w-9 min-h-9 inline-flex items-center justify-center gap-1 px-2 sm:px-2.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
              style={{
                borderColor: isReadingAloud ? 'var(--accent-primary)' : 'var(--border-subtle)',
                backgroundColor: isReadingAloud ? 'var(--accent-primary)' : 'var(--bg-surface)',
                color: isReadingAloud ? 'var(--accent-contrast)' : 'var(--text-primary)'
              }}
              title={isReadingAloud ? '停止朗读' : '从当前位置开始连续朗读本章'}
            >
              {isReadingAloud ? (
                <Square className="w-3 h-3 fill-current" />
              ) : (
                <Headphones className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">{isReadingAloud ? '停止' : '朗读'}</span>
            </button>

            <div className="hidden sm:flex items-center gap-1">
              <div
                ref={(el) => {
                  headerMenuRefs.current.audio = el;
                }}
                className="relative"
              >
                <button
                  type="button"
                  aria-label="整章语音预合成"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenHeaderMenu((cur) => (cur === 'audio' ? null : 'audio'));
                  }}
                  className="min-w-9 min-h-9 inline-flex items-center justify-center gap-1 px-2 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                  style={
                    isPrefetchRunning || isAudioReady || openHeaderMenu === 'audio'
                      ? {
                          borderColor: 'var(--accent-primary)',
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent-primary)'
                        }
                      : {
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-surface)',
                          color:
                            ttsStatus && !ttsStatus.supported
                              ? 'var(--text-muted)'
                              : 'var(--text-primary)'
                        }
                  }
                  title={
                    isPrefetchRunning
                      ? `正在预合成整章音频 (${prefetchJob.completedSentences}/${prefetchJob.totalSentences})`
                      : isAudioReady
                        ? '本章音频已全部就绪'
                        : ttsStatus?.supported
                          ? `本章音频已缓存 ${ttsStatus.cachedSentences}/${ttsStatus.totalSentences}`
                          : ttsStatus?.reason || '章节音频预合成'
                  }
                >
                  {isPrefetchRunning ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>
                        {prefetchJob.completedSentences}/{prefetchJob.totalSentences}
                      </span>
                    </>
                  ) : isAudioReady ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span className="hidden xl:inline">已就绪</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5" />
                      {ttsStatus?.supported && (
                        <span className="hidden xl:inline">
                          音频 {ttsStatus.cachedSentences}/{ttsStatus.totalSentences}
                        </span>
                      )}
                    </>
                  )}
                </button>

                {openHeaderMenu === 'audio' && (
                  <div
                    className="surface-card rounded-2xl p-4 shadow-xl fixed left-3 right-3 top-14 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 max-h-[calc(100dvh-4.5rem)] overflow-y-auto z-50 space-y-3"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold">本章音频预合成</span>
                      <button
                        type="button"
                        aria-label="关闭音频预合成菜单"
                        onClick={() => setOpenHeaderMenu(null)}
                        className="min-w-7 min-h-7 flex items-center justify-center rounded-lg text-muted hover:text-primary cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {audioPanelContent}
                  </div>
                )}
              </div>

              <button
                type="button"
                aria-label={chunkEditMode ? '退出划分意群' : '划分意群'}
                onClick={() => {
                  setOpenHeaderMenu(null);
                  setChunkEditMode((v) => {
                    const next = !v;
                    if (!next) setEditingSentenceId(null);
                    setLookupTarget(null);
                    setCustomSelHint(null);
                    return next;
                  });
                }}
                className="min-w-9 min-h-9 inline-flex items-center justify-center gap-1 px-2.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                style={{
                  borderColor: chunkEditMode ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  backgroundColor: chunkEditMode ? 'var(--accent-primary)' : 'var(--bg-surface)',
                  color: chunkEditMode ? 'var(--accent-contrast)' : 'var(--text-primary)'
                }}
                title="开启手动划分意群模式：点击任意句子即可自由添加/取消分隔符"
              >
                <Scissors className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">{chunkEditMode ? '退出划分' : '划分意群'}</span>
              </button>

              <div
                ref={(el) => {
                  headerMenuRefs.current.pp = el;
                }}
                className="relative"
              >
                {activeBookJob ? (
                  <button
                    type="button"
                    aria-label={`AI 预处理进行中 ${activeBookJob.progressPct}%`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenHeaderMenu((cur) => (cur === 'pp' ? null : 'pp'));
                    }}
                    className="min-w-9 min-h-9 inline-flex items-center justify-center gap-1.5 px-2.5 rounded-lg text-xs font-medium border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--accent-primary)',
                      color: 'var(--accent-primary)'
                    }}
                  >
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{activeBookJob.progressPct}%</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label="AI 预处理"
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenHeaderMenu((cur) => (cur === 'pp' ? null : 'pp'));
                    }}
                    className="min-w-9 min-h-9 inline-flex items-center justify-center gap-1 px-2.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                    style={{
                      borderColor:
                        chapter.analysisStatus === 'done' || openHeaderMenu === 'pp'
                          ? 'var(--accent-primary)'
                          : 'var(--border-subtle)',
                      backgroundColor:
                        chapter.analysisStatus === 'done' || openHeaderMenu === 'pp'
                          ? 'var(--accent-soft)'
                          : 'var(--bg-surface)',
                      color:
                        chapter.analysisStatus === 'done' || openHeaderMenu === 'pp'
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
                      {chapter.analysisStatus === 'done' ? '已预处理' : 'AI 预处理'}
                    </span>
                  </button>
                )}

                {openHeaderMenu === 'pp' && (
                  <div
                    className="surface-card rounded-2xl p-4 shadow-xl fixed left-3 right-3 top-14 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 max-h-[calc(100dvh-4.5rem)] overflow-y-auto z-50 space-y-2.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold">批量预处理本章</span>
                      <button
                        type="button"
                        aria-label="关闭预处理菜单"
                        onClick={() => setOpenHeaderMenu(null)}
                        className="min-w-7 min-h-7 flex items-center justify-center rounded-lg text-muted hover:text-primary cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {preprocessPanelContent}
                  </div>
                )}
              </div>

              <button
                type="button"
                aria-label="读前热身"
                disabled={loadWarmupMutation.isPending}
                onClick={() => {
                  setOpenHeaderMenu(null);
                  loadWarmupMutation.mutate({ duration: warmupDuration, bookId, chapterIndex });
                }}
                className="min-w-9 min-h-9 inline-flex items-center justify-center gap-1 px-2.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)'
                }}
                title="启动本章阅读前意群热身训练"
              >
                {loadWarmupMutation.isPending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Flame className="w-3.5 h-3.5" style={{ color: 'var(--phrase-border)' }} />
                )}
                <span className="hidden lg:inline">读前热身</span>
              </button>
            </div>

            <div
              ref={(el) => {
                headerMenuRefs.current.typo = el;
              }}
              className="relative"
            >
              <button
                type="button"
                aria-label="阅读排版设置"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenHeaderMenu((cur) => (cur === 'typo' ? null : 'typo'));
                }}
                className="min-w-9 min-h-9 inline-flex items-center justify-center gap-1 px-2 sm:px-2.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                style={{
                  borderColor:
                    openHeaderMenu === 'typo' ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  backgroundColor:
                    openHeaderMenu === 'typo' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  color:
                    openHeaderMenu === 'typo' ? 'var(--accent-primary)' : 'var(--text-primary)'
                }}
              >
                <Type className="w-3.5 h-3.5" />
                <span className="hidden md:inline">排版</span>
              </button>

              {openHeaderMenu === 'typo' && (
                <div
                  className="surface-card rounded-2xl p-4 shadow-xl fixed left-3 right-3 top-14 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 max-h-[calc(100dvh-4.5rem)] overflow-y-auto z-50 space-y-4"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold">阅读排版与意群样式</span>
                    <button
                      type="button"
                      aria-label="关闭排版设置"
                      onClick={() => setOpenHeaderMenu(null)}
                      className="min-w-7 min-h-7 flex items-center justify-center rounded-lg text-muted hover:text-primary cursor-pointer"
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

                  <div
                    className="pt-3 border-t space-y-2.5"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold flex items-center gap-1.5">
                        <Volume2 className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                        <span>朗读</span>
                      </span>
                      <span className="text-[10px] text-muted truncate max-w-[150px]" title={describeTtsVoice(ttsDraft)}>
                        {describeTtsProvider(ttsDraft)} · {describeTtsVoice(ttsDraft)}
                      </span>
                    </div>

                    {ttsDraft.provider === 'browser' && (
                      <div className="grid grid-cols-3 gap-1">
                        {TTS_ACCENT_OPTIONS.slice(0, 3).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => updateTtsPref({ accent: opt.id, browserVoiceName: '' })}
                            className="py-1 rounded-lg text-[11px] font-medium border cursor-pointer"
                            style={{
                              borderColor:
                                ttsDraft.accent === opt.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                              backgroundColor:
                                ttsDraft.accent === opt.id ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                            }}
                          >
                            {opt.shortLabel}
                          </button>
                        ))}
                      </div>
                    )}

                    {ttsDraft.provider === 'openai_compatible' &&
                      (() => {
                        const group = TTS_VOICE_CATALOG.find((v) => v.id === ttsDraft.voice)?.group ?? 'openai';
                        return (
                          <div className="grid grid-cols-2 gap-1">
                            {TTS_VOICE_CATALOG.filter((v) => v.group === group)
                              .slice(0, 4)
                              .map((v) => (
                                <button
                                  key={v.id}
                                  type="button"
                                  onClick={() => updateTtsPref({ voice: v.id })}
                                  className="py-1 px-1.5 rounded-lg text-[11px] font-medium border cursor-pointer truncate"
                                  style={{
                                    borderColor:
                                      ttsDraft.voice === v.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                                    backgroundColor:
                                      ttsDraft.voice === v.id ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                                  }}
                                  title={v.style}
                                >
                                  {v.label}
                                </button>
                              ))}
                          </div>
                        );
                      })()}

                    <div className="space-y-1">
                      <div className="flex justify-between text-xs text-secondary">
                        <span>语速</span>
                        <span>{ttsDraft.speed.toFixed(2)}x</span>
                      </div>
                      <input
                        type="range"
                        min={0.5}
                        max={1.8}
                        step={0.05}
                        value={ttsDraft.speed}
                        onChange={(e) => updateTtsPref({ speed: Number(e.target.value) })}
                        className="w-full accent-teal-700 cursor-pointer"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setOpenHeaderMenu(null);
                          if (isReadingAloud) tts.stop();
                          else startReadAloud();
                        }}
                        className="btn-primary py-1 px-2.5 text-[11px]"
                      >
                        {isReadingAloud ? <Square className="w-3 h-3 fill-current" /> : <Headphones className="w-3 h-3" />}
                        <span>{isReadingAloud ? '停止朗读' : '朗读本章'}</span>
                      </button>
                      <Link
                        to="/settings"
                        onClick={() => setOpenHeaderMenu(null)}
                        className="text-[11px] font-medium no-underline hover:underline"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        换引擎 / 音色 →
                      </Link>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div
              ref={(el) => {
                headerMenuRefs.current.more = el;
              }}
              className="relative sm:hidden"
            >
              <button
                type="button"
                aria-label="更多阅读工具"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenHeaderMenu((cur) => (cur === 'more' ? null : 'more'));
                }}
                className="relative min-w-9 min-h-9 inline-flex items-center justify-center rounded-lg border cursor-pointer transition-colors"
                style={{
                  borderColor:
                    openHeaderMenu === 'more' || hasBackgroundActivity
                      ? 'var(--accent-primary)'
                      : 'var(--border-subtle)',
                  backgroundColor:
                    openHeaderMenu === 'more' || hasBackgroundActivity
                      ? 'var(--accent-soft)'
                      : 'var(--bg-surface)',
                  color:
                    openHeaderMenu === 'more' || hasBackgroundActivity
                      ? 'var(--accent-primary)'
                      : 'var(--text-primary)'
                }}
              >
                {hasBackgroundActivity ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <MoreHorizontal className="w-4 h-4" />
                )}
                {hasBackgroundActivity && (
                  <span
                    className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                  />
                )}
              </button>

              {openHeaderMenu === 'more' && (
                <div
                  className="surface-card rounded-2xl p-4 shadow-xl fixed left-3 right-3 top-14 max-h-[calc(100dvh-4.5rem)] overflow-y-auto z-50 space-y-4"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold">更多阅读工具</span>
                    <button
                      type="button"
                      aria-label="关闭更多阅读工具"
                      onClick={() => setOpenHeaderMenu(null)}
                      className="min-w-8 min-h-8 flex items-center justify-center rounded-lg text-muted hover:text-primary cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenHeaderMenu(null);
                        setChunkEditMode((v) => {
                          const next = !v;
                          if (!next) setEditingSentenceId(null);
                          setLookupTarget(null);
                          setCustomSelHint(null);
                          return next;
                        });
                      }}
                      className="min-h-10 rounded-xl px-3 py-2 border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      style={{
                        borderColor: chunkEditMode ? 'var(--accent-primary)' : 'var(--border-subtle)',
                        backgroundColor: chunkEditMode ? 'var(--accent-primary)' : 'var(--bg-canvas)',
                        color: chunkEditMode ? 'var(--accent-contrast)' : 'var(--text-primary)'
                      }}
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      <span>{chunkEditMode ? '退出划分' : '划分意群'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={loadWarmupMutation.isPending}
                      onClick={() => {
                        setOpenHeaderMenu(null);
                        loadWarmupMutation.mutate({ duration: warmupDuration, bookId, chapterIndex });
                      }}
                      className="min-h-10 rounded-xl px-3 py-2 border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--text-primary)'
                      }}
                    >
                      {loadWarmupMutation.isPending ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Flame className="w-3.5 h-3.5" style={{ color: 'var(--phrase-border)' }} />
                      )}
                      <span>读前热身</span>
                    </button>
                  </div>

                  <div className="pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div className="text-xs font-bold flex items-center gap-1.5">
                      <Download className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                      <span>整章语音预合成</span>
                    </div>
                    {audioPanelContent}
                  </div>

                  <div className="pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div className="text-xs font-bold flex items-center gap-1.5">
                      <Zap className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                      <span>AI 预处理</span>
                    </div>
                    {preprocessPanelContent}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {chunkEditMode && (
        <div
          className="border-b px-4 py-2 text-xs font-medium flex flex-wrap items-center justify-center gap-3"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--accent-primary)'
          }}
        >
          <span>已进入「手动划分意群模式」：点击正文中的任意句子即可展开词间分隔编辑器，自由划出你的意群并请 AI 点评！</span>
          <button
            type="button"
            onClick={() => {
              setChunkEditMode(false);
              setEditingSentenceId(null);
            }}
            className="px-2.5 py-0.5 rounded-md border text-[11px] font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--accent-primary)',
              color: 'var(--accent-primary)'
            }}
          >
            退出划分
          </button>
        </div>
      )}

      {restoredNotice && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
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

      <main
        className={`flex-1 w-full mx-auto px-5 sm:px-8 pt-10 sm:pt-14 ${
          hasBottomFloatingBar ? 'pb-36' : 'pb-24'
        }`}
        style={{ maxWidth: `${reader.maxWidth}px` }}
      >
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
                    onClick={() =>
                      loadWarmupMutation.mutate({ duration: warmupDuration, bookId, chapterIndex })
                    }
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

        <article
          key={`${bookId}:${chapterIndex}`}
          onMouseUp={handleArticleMouseUp}
          onPointerUp={handleArticleMouseUp}
          onTouchEnd={handleArticleTouchEnd}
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
                const isBeingRead = readingSentenceId === sent.id;

                return (
                  <span
                    key={sent.id}
                    data-sent-wrap={sent.id}
                    className={`group/sent inline transition-colors duration-200 ${
                      chunkEditMode
                        ? 'rounded-lg px-1 py-0.5 hover:bg-teal-700/10 cursor-pointer'
                        : ''
                    } ${isBeingRead ? 'rounded-md' : ''}`}
                    style={
                      isBeingRead
                        ? {
                            backgroundColor: 'var(--accent-soft)',
                            boxShadow: '0 0 0 3px var(--accent-soft)'
                          }
                        : undefined
                    }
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

                    {!chunkEditMode && (
                      <span className="inline-flex items-center align-middle ml-1 gap-0.5 font-sans">
                        {(() => {
                          const sentSpeakId = `sent:${sent.id}`;
                          const isThisLoading =
                            !isReadingAloud && tts.state.status === 'loading' && tts.state.activeId === sentSpeakId;
                          const isThisPlaying =
                            !isReadingAloud && tts.state.status === 'playing' && tts.state.activeId === sentSpeakId;
                          const isActive = isThisLoading || isThisPlaying;
                          return (
                            <button
                              type="button"
                              aria-label={
                                isReadingAloud
                                  ? '从本句继续朗读'
                                  : isActive
                                    ? '停止朗读本句'
                                    : '朗读本句'
                              }
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenHeaderMenu(null);
                                if (isReadingAloud) startReadAloud(sent.id);
                                else speakText(sent.text, sentSpeakId);
                              }}
                              title={isReadingAloud ? '从这句继续朗读' : isActive ? '停止朗读本句' : '朗读本句'}
                              className={`min-w-7 min-h-7 inline-flex items-center justify-center rounded cursor-pointer transition-opacity text-[11px] ${
                                isActive
                                  ? 'opacity-100'
                                  : 'text-muted opacity-50 group-hover/sent:opacity-100 hover:text-primary hover:bg-black/5'
                              }`}
                              style={
                                isActive
                                  ? {
                                      backgroundColor: 'var(--accent-soft)',
                                      color: 'var(--accent-primary)'
                                    }
                                  : undefined
                              }
                            >
                              {isThisLoading ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : isThisPlaying ? (
                                <Square className="w-3 h-3 fill-current" />
                              ) : (
                                <Volume2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          );
                        })()}
                        <button
                          type="button"
                          aria-label="查看整句意群与语法解析"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenHeaderMenu(null);
                            setLookupTarget(null);
                            setDrawerSentenceId(sent.id);
                          }}
                          title="查看整句翻译、意群顺译与语法主干"
                          className="min-w-7 min-h-7 inline-flex items-center justify-center rounded text-muted opacity-50 group-hover/sent:opacity-100 hover:text-primary hover:bg-black/5 cursor-pointer transition-opacity text-[11px]"
                        >
                          <BookOpenText className="w-3.5 h-3.5" />
                        </button>
                      </span>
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
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={continueNovelMutation.isPending}
                    onClick={() =>
                      continueNovelMutation.mutate({
                        bookId,
                        chapterIndex,
                        directionHint: nextDirectionHint.trim(),
                        autoPrefetchTts: continueAutoTts
                      })
                    }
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
                  <button
                    type="button"
                    disabled={continueNovelMutation.isPending}
                    onClick={() =>
                      setWebAiTarget({
                        type: 'studio',
                        task: {
                          kind: 'novel_continue',
                          bookId,
                          params: {
                            directionHint: nextDirectionHint.trim(),
                            annotateChunks: true,
                            autoPrefetchTts: continueAutoTts
                          }
                        },
                        onCompleted: (res) => {
                          setWebAiTarget(null);
                          setContinueError(null);
                          setNextDirectionHint('');
                          queryClient.invalidateQueries({ queryKey: ['book', bookId] });
                          queryClient.invalidateQueries({ queryKey: ['books'] });
                          queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
                          navigate(`/read/${bookId}/${res.chapterIndex}`);
                        }
                      })
                    }
                    className="btn-secondary py-2 px-4 text-xs shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                    <span>网页 AI 免 Key 续写</span>
                  </button>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={continueAutoTts}
                  onChange={(e) => {
                    continueAutoTtsTouchedRef.current = true;
                    setContinueAutoTts(e.target.checked);
                  }}
                  className="accent-teal-700 w-3.5 h-3.5 cursor-pointer"
                />
                <span>
                  续写完自动后台预合成新章 TTS 音频
                  {savedTts.provider === 'browser' && (
                    <span className="text-[11px] text-muted ml-1">（需在线 TTS 引擎）</span>
                  )}
                </span>
              </label>

              {continueError && <div className="text-xs text-red-600">{continueError}</div>}
            </section>
          )}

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

      {customSelHint && !lookupTarget && (() => {
        const vw = typeof document !== 'undefined' ? document.documentElement.clientWidth : 1200;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const centerX = Math.max(
          84,
          Math.min(vw - 84, customSelHint.rect.left + customSelHint.rect.width / 2)
        );
        const top =
          customSelHint.rect.top - 44 < 64
            ? Math.min(vh - 52, customSelHint.rect.bottom + 10)
            : customSelHint.rect.top - 42;
        return (
          <div
            className="fixed z-50"
            style={{
              left: `${centerX}px`,
              top: `${top}px`,
              transform: 'translateX(-50%)'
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
              className="btn-primary py-1.5 px-3 text-xs shadow-lg whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>解析所选词组</span>
            </button>
          </div>
        );
      })()}

      {lookupTarget && (
        <PhrasePopover
          key={`${lookupTarget.sentence.id}:${lookupTarget.tokenIndex}:${lookupTarget.spanStart ?? ''}:${lookupTarget.spanEnd ?? ''}`}
          target={{
            ...lookupTarget,
            sentence: sentenceById.get(lookupTarget.sentence.id) ?? lookupTarget.sentence
          }}
          bookId={bookId}
          chapterId={chapter.id}
          onSpeak={speakText}
          onClose={() => setLookupTarget(null)}
          onOpenSentenceDrawer={(sent) => setDrawerSentenceId(sent.id)}
          onSentenceUpdated={refreshChapter}
        />
      )}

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

      {warmupPlan && (
        <ChunkWorkoutModal
          plan={warmupPlan}
          onClose={() => {
            setWarmupPlan(null);
            refreshChapter();
          }}
        />
      )}

      {webAiTarget && (
        <div className="relative z-[60]">
          <WebAiBridgeModal target={webAiTarget} onClose={() => setWebAiTarget(null)} />
        </div>
      )}

      {isReadingAloud && tts.state.queue && (
        <div
          className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-30 w-[min(560px,calc(100vw-24px))] surface-card rounded-2xl shadow-2xl border px-3 py-2.5"
          style={{ borderColor: 'var(--accent-primary)' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="上一句"
              onClick={() => tts.prev()}
              disabled={tts.state.queue.index === 0}
              title="上一句"
              className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-secondary hover:text-primary hover:bg-black/5 cursor-pointer disabled:opacity-30 disabled:cursor-default"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label={tts.state.status === 'paused' ? '继续朗读' : '暂停朗读'}
              onClick={() => tts.togglePause()}
              title={tts.state.status === 'paused' ? '继续' : '暂停'}
              className="w-9 h-9 rounded-full flex items-center justify-center cursor-pointer shrink-0"
              style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-contrast)' }}
            >
              {tts.state.status === 'loading' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : tts.state.status === 'paused' ? (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              ) : (
                <Pause className="w-4 h-4 fill-current" />
              )}
            </button>
            <button
              type="button"
              aria-label="下一句"
              onClick={() => tts.next()}
              title="下一句"
              className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-secondary hover:text-primary hover:bg-black/5 cursor-pointer"
            >
              <SkipForward className="w-4 h-4" />
            </button>

            <div className="min-w-0 flex-1 px-1">
              <div className="flex items-center justify-between gap-2 text-[10px] text-muted">
                <span className="truncate">
                  {tts.state.queue.label} · 第 {tts.state.queue.index + 1}/{tts.state.queue.total} 句
                </span>
                <span className="shrink-0">
                  {tts.state.providerUsed === 'browser' && ttsDraft.provider !== 'browser'
                    ? '浏览器语音（回退）'
                    : describeTtsVoice(ttsDraft)}
                </span>
              </div>
              <div
                className="h-1 rounded-full mt-1 overflow-hidden"
                style={{ backgroundColor: 'var(--bg-subtle)' }}
              >
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${((tts.state.queue.index + 1) / tts.state.queue.total) * 100}%`,
                    backgroundColor: 'var(--accent-primary)'
                  }}
                />
              </div>
            </div>

            <select
              aria-label="朗读语速"
              value={Number(ttsDraft.speed.toFixed(2))}
              onChange={(e) => {
                const nextSpeed = Number(e.target.value);
                if (Number.isFinite(nextSpeed) && nextSpeed >= 0.5) {
                  updateTtsPref({ speed: nextSpeed });
                }
              }}
              className="text-[11px] rounded-lg border px-1.5 py-1 cursor-pointer shrink-0"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-canvas)',
                color: 'var(--text-primary)'
              }}
              title="语速（实时生效）"
            >
              {!READER_SPEED_OPTIONS.includes(
                Number(ttsDraft.speed.toFixed(2)) as (typeof READER_SPEED_OPTIONS)[number]
              ) && (
                <option value={Number(ttsDraft.speed.toFixed(2))}>{ttsDraft.speed.toFixed(2)}x</option>
              )}
              {READER_SPEED_OPTIONS.map((sp) => (
                <option key={sp} value={sp}>
                  {sp}x
                </option>
              ))}
            </select>

            <button
              type="button"
              aria-label="停止朗读"
              onClick={() => tts.stop()}
              title="停止朗读"
              className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {(tts.state.error || tts.state.notice) && (
            <div
              className={`mt-1.5 text-[11px] truncate ${
                tts.state.error ? 'text-red-600' : 'text-[color:var(--tone-warn)]'
              }`}
              title={tts.state.error || tts.state.notice || ''}
            >
              {tts.state.error || tts.state.notice}
            </div>
          )}
        </div>
      )}

      {!isReadingAloud && (tts.state.status !== 'idle' || tts.state.notice || tts.state.error) && (
        <div
          className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-30 max-w-xs surface-card rounded-2xl px-3.5 py-2.5 shadow-xl border flex items-center gap-2.5 text-xs"
          style={{
            borderColor: tts.state.error ? 'var(--tone-danger)' : 'var(--accent-primary)'
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {tts.state.status === 'loading' ? (
            <Loader2
              className="w-4 h-4 animate-spin shrink-0"
              style={{ color: 'var(--accent-primary)' }}
            />
          ) : tts.state.error ? (
            <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
          ) : (
            <Volume2
              className="w-4 h-4 shrink-0"
              style={{ color: 'var(--accent-primary)' }}
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium text-primary" title={tts.state.error || undefined}>
              {tts.state.error
                ? tts.state.error
                : tts.state.status === 'loading'
                  ? '正在合成语音...'
                  : tts.state.status === 'idle'
                    ? tts.state.notice
                    : tts.state.activeText || '正在朗读'}
            </div>
            {tts.state.notice && tts.state.status !== 'idle' && (
              <div className="text-[10px] text-[color:var(--tone-warn)] truncate">
                {tts.state.notice}
              </div>
            )}
          </div>
          {tts.state.status !== 'idle' ? (
            <button
              type="button"
              aria-label="停止朗读"
              onClick={() => tts.stop()}
              title="停止朗读"
              className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg hover:bg-black/5 text-secondary hover:text-primary cursor-pointer shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              aria-label="关闭朗读提示"
              onClick={() => ttsPlayer.dismissMessage()}
              title="关闭"
              className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg hover:bg-black/5 text-muted hover:text-primary cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {tocOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/45 flex"
          onClick={() => setTocOpen(false)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="章节目录"
            className="w-80 max-w-[85vw] h-dvh border-r flex flex-col shadow-2xl"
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
                <div className="font-bold text-sm line-clamp-2">{book.title}</div>
                <div className="text-[11px] text-muted">共 {chapters.length} 章</div>
              </div>
              <button
                type="button"
                aria-label="关闭目录"
                onClick={() => setTocOpen(false)}
                className="min-w-8 min-h-8 flex items-center justify-center rounded-lg text-muted hover:text-primary cursor-pointer shrink-0"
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
                      <span className="text-sm font-medium line-clamp-2">{ch.title}</span>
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
