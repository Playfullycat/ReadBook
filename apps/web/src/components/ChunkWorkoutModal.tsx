import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  joinTokens,
  type DailyTrainingOverview,
  type WorkoutPlan
} from '@readbook/shared';
import {
  X,
  Volume2,
  BookmarkPlus,
  BookmarkCheck,
  Scissors,
  Play,
  Pause,
  RotateCcw,
  Check,
  ChevronRight,
  AlertTriangle,
  Sparkles,
  Gauge,
  Flame,
  Loader2,
  SkipForward
} from 'lucide-react';
import { api } from '../lib/api';
import { useTtsPlayer } from '../lib/tts';

type StageKey = 'phrases' | 'slash' | 'pacer' | 'summary';

interface SlashResult {
  score: number;
  summary: string;
  brokenPhrases: Array<{ phrase: string; meaning?: string; reason: string }>;
  tips: string[];
  diffs: Array<{
    splitAfter: number;
    status: 'exact' | 'user_only' | 'ai_only' | 'breaks_phrase';
    brokenPhrase?: string;
  }>;
  comparison: { exactMatches: number; userSplits: number; aiSplits: number };
}

interface ChunkWorkoutModalProps {
  plan: WorkoutPlan;
  onClose: () => void;
  onCompleted?: (overview: DailyTrainingOverview) => void;
}

function highlightPhrase(sentence: string, phrase: string) {
  if (!sentence || !phrase) return sentence;
  const idx = sentence.toLowerCase().indexOf(phrase.toLowerCase());
  if (idx < 0) return sentence;
  return (
    <>
      {sentence.slice(0, idx)}
      <mark
        className="rounded px-1 py-0.5 font-semibold"
        style={{ backgroundColor: 'var(--phrase-bg)', color: 'var(--text-primary)' }}
      >
        {sentence.slice(idx, idx + phrase.length)}
      </mark>
      {sentence.slice(idx + phrase.length)}
    </>
  );
}

export function ChunkWorkoutModal({ plan, onClose, onCompleted }: ChunkWorkoutModalProps) {
  const queryClient = useQueryClient();
  const startedAtRef = useRef<number>(Date.now());

  const initialStage: StageKey =
    plan.phrases.length > 0 ? 'phrases' : plan.slashItems.length > 0 ? 'slash' : 'pacer';
  const [stage, setStage] = useState<StageKey>(initialStage);

  // Stage 1: Phrase Flash state
  const [phraseIdx, setPhraseIdx] = useState(0);
  const [phraseRevealed, setPhraseRevealed] = useState(false);
  const [phrasesReviewed, setPhrasesReviewed] = useState(0);
  const [savedPhrases, setSavedPhrases] = useState<Set<string>>(new Set());

  // Stage 2: Chunk Slashing Drill state
  const [slashIdx, setSlashIdx] = useState(0);
  const [userSplits, setUserSplits] = useState<number[]>([]);
  const [slashResult, setSlashResult] = useState<SlashResult | null>(null);
  const [slashScores, setSlashScores] = useState<number[]>([]);

  // Stage 3: Chunk Pacer state
  const [wpm, setWpm] = useState(200);
  const [pacerIdx, setPacerIdx] = useState(0);
  const [pacerRunning, setPacerRunning] = useState(false);
  const [pacerFinished, setPacerFinished] = useState(false);
  const [showPacerGloss, setShowPacerGloss] = useState(false);
  const [speakPacer, setSpeakPacer] = useState(false);

  // Summary state
  const [savedOverview, setSavedOverview] = useState<DailyTrainingOverview | null>(null);
  const completedSentRef = useRef(false);

  const reviewVocabMutation = useMutation({
    mutationFn: ({ id, quality }: { id: string; quality: 1 | 2 | 3 | 4 }) =>
      api.reviewVocabItem(id, quality),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vocab'] });
    }
  });

  const saveVocabMutation = useMutation({
    mutationFn: api.createVocabItem,
    onSuccess: (res) => {
      setSavedPhrases((prev) => new Set(prev).add(res.item.text.toLowerCase()));
      queryClient.invalidateQueries({ queryKey: ['vocab'] });
    }
  });

  const evaluateSlashMutation = useMutation({
    mutationFn: api.evaluateSlashPractice,
    onSuccess: (res) => {
      setSlashResult(res.evaluation);
      setSlashScores((prev) => [...prev, res.evaluation.score]);
    }
  });

  const completeMutation = useMutation({
    mutationFn: api.completeTrainingSession,
    onSuccess: (res) => {
      setSavedOverview(res.overview);
      queryClient.invalidateQueries({ queryKey: ['training-overview'] });
      if (plan.bookId && plan.chapterIndex !== undefined) {
        queryClient.invalidateQueries({
          queryKey: ['chapter', plan.bookId, plan.chapterIndex]
        });
        queryClient.invalidateQueries({ queryKey: ['book', plan.bookId] });
      }
      onCompleted?.(res.overview);
    },
    onError: () => {
      completedSentRef.current = false;
    }
  });

  const tts = useTtsPlayer();

  const speak = (text: string, rate?: number) => {
    tts.speak(text, {
      speedOverride: rate,
      toggle: rate === undefined
    });
  };

  // Chunk Pacer timer engine
  useEffect(() => {
    if (stage !== 'pacer' || !pacerRunning) {
      if (speakPacer) tts.stop();
      return;
    }
    const chunks = plan.pacer.chunks;
    if (pacerIdx >= chunks.length) {
      setPacerRunning(false);
      setPacerFinished(true);
      return;
    }

    const activeChunk = chunks[pacerIdx];
    if (speakPacer) {
      tts.speak(activeChunk.text, {
        speedOverride: Math.min(1.5, Math.max(0.8, wpm / 190)),
        toggle: false
      });
    }

    const baseMs = (activeChunk.wordCount / wpm) * 60_000;
    const delayMs = Math.max(300, Math.round(baseMs + (activeChunk.sentenceEnd ? 220 : 0)));

    const timer = window.setTimeout(() => {
      if (pacerIdx + 1 >= chunks.length) {
        setPacerRunning(false);
        setPacerFinished(true);
      } else {
        setPacerIdx((i) => i + 1);
      }
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [stage, pacerRunning, pacerIdx, wpm, plan.pacer.chunks, speakPacer, tts.speak]);

  // Cleanup TTS playback on unmount & Escape key dismiss
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      tts.stop();
    };
  }, [onClose, tts.stop]);

  const avgSlashAccuracy = useMemo(() => {
    if (slashScores.length === 0) return 0;
    return Math.round(slashScores.reduce((a, b) => a + b, 0) / slashScores.length);
  }, [slashScores]);

  const finishWorkout = () => {
    setPacerRunning(false);
    setStage('summary');
    if (completedSentRef.current) return;
    completedSentRef.current = true;

    const durationSec = Math.max(10, Math.round((Date.now() - startedAtRef.current) / 1000));
    completeMutation.mutate({
      type: plan.kind,
      bookId: plan.bookId ?? null,
      chapterId: plan.chapterId ?? null,
      durationSec,
      wpmScore: wpm,
      chunkAccuracy: avgSlashAccuracy,
      phrasesReviewed
    });
  };

  const advanceToSlashOrPacer = () => {
    if (plan.slashItems.length > 0) {
      setStage('slash');
    } else {
      setStage('pacer');
    }
  };

  const handleNextPhrase = (srsQuality?: 1 | 2 | 3 | 4) => {
    const current = plan.phrases[phraseIdx];
    if (current?.vocabId && srsQuality) {
      reviewVocabMutation.mutate({ id: current.vocabId, quality: srsQuality });
    }
    setPhrasesReviewed((n) => n + 1);
    setPhraseRevealed(false);
    if (phraseIdx + 1 >= plan.phrases.length) {
      advanceToSlashOrPacer();
    } else {
      setPhraseIdx((i) => i + 1);
    }
  };

  const currentPhrase = plan.phrases[phraseIdx];
  const currentSlash = plan.slashItems[slashIdx];
  const splitSet = useMemo(() => new Set(userSplits), [userSplits]);
  const diffMap = useMemo(() => {
    const m = new Map<number, SlashResult['diffs'][number]>();
    if (slashResult) {
      for (const d of slashResult.diffs) m.set(d.splitAfter, d);
    }
    return m;
  }, [slashResult]);

  // Group pacer chunks into paragraphs for clean editorial layout
  const pacerParagraphs = useMemo(() => {
    const groups: Array<Array<{ chunk: WorkoutPlan['pacer']['chunks'][number]; globalIdx: number }>> = [];
    let current: Array<{ chunk: WorkoutPlan['pacer']['chunks'][number]; globalIdx: number }> = [];
    plan.pacer.chunks.forEach((chunk, idx) => {
      current.push({ chunk, globalIdx: idx });
      if (chunk.paragraphEnd) {
        groups.push(current);
        current = [];
      }
    });
    if (current.length > 0) groups.push(current);
    return groups;
  }, [plan.pacer.chunks]);

  const STEPS: Array<{ key: StageKey; label: string }> = [
    { key: 'phrases', label: '1. 词组预热' },
    { key: 'slash', label: '2. 意群切分' },
    { key: 'pacer', label: '3. 节奏视读' }
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[3px] flex items-center justify-center p-3 sm:p-5">
      <div
        className="surface-card rounded-3xl w-full max-w-3xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header + Stepper */}
        <div
          className="px-5 sm:px-6 py-4 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <h2 className="font-bold text-sm sm:text-base truncate m-0">{plan.title}</h2>
            </div>
            <p className="text-[11px] text-muted truncate m-0 mt-0.5">{plan.subtitle}</p>
          </div>

          <div className="hidden md:flex items-center gap-1.5">
            {STEPS.map((st) => {
              const active = stage === st.key;
              return (
                <button
                  key={st.key}
                  type="button"
                  onClick={() => {
                    if (stage === 'summary') return;
                    if (st.key === 'phrases' && plan.phrases.length === 0) return;
                    if (st.key === 'slash' && plan.slashItems.length === 0) return;
                    setPacerRunning(false);
                    setStage(st.key);
                  }}
                  className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
                  style={
                    active
                      ? { backgroundColor: 'var(--accent-primary)', color: 'var(--accent-contrast)' }
                      : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }
                  }
                >
                  {st.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭训练窗口"
            className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Main Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-7">
          {/* STAGE 1: Phrase Flash */}
          {stage === 'phrases' && currentPhrase && (
            <div className="max-w-xl mx-auto space-y-5">
              <div className="flex items-center justify-between text-xs text-muted">
                <span>
                  高频词组扫雷 · 第 {phraseIdx + 1} / {plan.phrases.length} 个
                </span>
                <button
                  type="button"
                  onClick={advanceToSlashOrPacer}
                  className="inline-flex items-center gap-1 text-muted hover:text-primary cursor-pointer"
                >
                  <span>跳过本步</span>
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
              </div>

              <div
                className="rounded-2xl p-6 sm:p-8 border text-center space-y-4"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <span
                  className="inline-block text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                  style={{
                    backgroundColor: 'var(--phrase-bg)',
                    color: 'var(--phrase-border)'
                  }}
                >
                  {currentPhrase.type}
                  {currentPhrase.source === 'vocab_srs' ? ' · 词组本待复习' : ''}
                </span>

                <div className="font-reading-serif text-3xl font-bold tracking-tight">
                  {currentPhrase.text}
                </div>

                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => speak(currentPhrase.text)}
                    className="btn-secondary py-1.5 px-3 text-xs"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>听词组发音</span>
                  </button>
                  {currentPhrase.source !== 'vocab_srs' && (
                    <button
                      type="button"
                      disabled={
                        savedPhrases.has(currentPhrase.text.toLowerCase()) ||
                        saveVocabMutation.isPending
                      }
                      onClick={() =>
                        saveVocabMutation.mutate({
                          text: currentPhrase.text,
                          lemma: currentPhrase.lemma,
                          kind: 'phrase',
                          meaning: currentPhrase.meaning,
                          phonetic: '',
                          note: currentPhrase.note ?? '',
                          contextSentence: currentPhrase.contextSentence,
                          bookId: plan.bookId ?? null,
                          chapterId: plan.chapterId ?? null
                        })
                      }
                      className="btn-secondary py-1.5 px-3 text-xs"
                    >
                      {savedPhrases.has(currentPhrase.text.toLowerCase()) ? (
                        <>
                          <BookmarkCheck
                            className="w-3.5 h-3.5"
                            style={{ color: 'var(--accent-primary)' }}
                          />
                          <span>已收藏</span>
                        </>
                      ) : (
                        <>
                          <BookmarkPlus className="w-3.5 h-3.5" />
                          <span>加入词组本</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {currentPhrase.contextSentence && (
                  <p className="font-reading-serif text-sm text-secondary leading-relaxed pt-2 m-0">
                    {highlightPhrase(currentPhrase.contextSentence, currentPhrase.text)}
                  </p>
                )}
              </div>

              {phraseRevealed ? (
                <div className="space-y-4">
                  <div
                    className="rounded-xl p-4 text-center space-y-1"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="text-base font-bold text-primary">{currentPhrase.meaning}</div>
                    {currentPhrase.note && (
                      <div className="text-xs text-secondary">{currentPhrase.note}</div>
                    )}
                  </div>

                  {currentPhrase.vocabId ? (
                    <div className="grid grid-cols-4 gap-2">
                      {(
                        [
                          { q: 1, label: '忘记', sub: '稍后重来', tone: 'var(--tone-danger)' },
                          { q: 2, label: '模糊', sub: '短期巩固', tone: 'var(--tone-warn)' },
                          { q: 3, label: '记住', sub: '按期复习', tone: 'var(--tone-ok)' },
                          { q: 4, label: '秒懂', sub: '拉长间隔', tone: 'var(--tone-great)' }
                        ] as const
                      ).map((b) => (
                        <button
                          key={b.q}
                          type="button"
                          onClick={() => handleNextPhrase(b.q)}
                          className="rounded-xl py-2.5 border text-center cursor-pointer"
                          style={{
                            borderColor: b.tone,
                            color: b.tone,
                            backgroundColor: 'var(--bg-canvas)'
                          }}
                        >
                          <div className="text-xs font-bold">{b.label}</div>
                          <div className="text-[10px] opacity-80">{b.sub}</div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleNextPhrase()}
                      className="btn-primary w-full py-2.5"
                    >
                      <span>
                        {phraseIdx + 1 >= plan.phrases.length
                          ? '进入下一步：意群切分热身'
                          : '记住了，下一个词组'}
                      </span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setPhraseRevealed(true)}
                  className="btn-primary w-full py-2.5"
                >
                  先在大脑中形成画面，点击揭晓语境释义
                </button>
              )}
            </div>
          )}

          {/* STAGE 2: Active Chunk Slashing */}
          {stage === 'slash' && currentSlash && (
            <div className="space-y-5">
              <div className="flex items-center justify-between text-xs text-muted">
                <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--accent-primary)' }}>
                  <Scissors className="w-4 h-4" />
                  <span>
                    手动意群切分热身 · 第 {slashIdx + 1} / {plan.slashItems.length} 句（点击词间空隙添加 /）
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setStage('pacer')}
                  className="inline-flex items-center gap-1 text-muted hover:text-primary cursor-pointer"
                >
                  <span>跳至节奏视读</span>
                  <SkipForward className="w-3.5 h-3.5" />
                </button>
              </div>

              <div
                className="rounded-2xl p-5 border font-reading-serif text-lg sm:text-xl leading-loose flex flex-wrap items-center gap-y-2"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                {currentSlash.tokens.map((tok, idx) => {
                  const isLast = idx === currentSlash.tokens.length - 1;
                  const active = splitSet.has(idx);
                  const diff = diffMap.get(idx);

                  let bg = 'transparent';
                  let color = 'var(--text-muted)';
                  let symbol = '·';

                  if (active) {
                    if (diff?.status === 'breaks_phrase') {
                      bg = 'rgba(239, 68, 68, 0.16)';
                      color = 'var(--tone-danger)';
                      symbol = '/';
                    } else {
                      bg = 'var(--accent-soft)';
                      color = 'var(--accent-primary)';
                      symbol = '/';
                    }
                  } else if (slashResult && diff?.status === 'ai_only') {
                    bg = 'rgba(217, 119, 6, 0.14)';
                    color = 'var(--tone-warn)';
                    symbol = '┆';
                  }

                  return (
                    <span key={idx} className="inline-flex items-center">
                      <span className="px-0.5 select-none">{tok}</span>
                      {!isLast && (
                        <button
                          type="button"
                          disabled={Boolean(slashResult)}
                          onClick={() =>
                            setUserSplits((prev) =>
                              prev.includes(idx)
                                ? prev.filter((x) => x !== idx)
                                : [...prev, idx].sort((a, b) => a - b)
                            )
                          }
                          className="mx-0.5 min-w-[22px] h-7 rounded-md font-sans text-sm font-bold flex items-center justify-center cursor-pointer transition-colors hover:bg-teal-700/15 disabled:cursor-default"
                          style={{ backgroundColor: bg, color }}
                        >
                          {symbol}
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>

              {!slashResult ? (
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setUserSplits([])}
                    className="btn-secondary text-xs"
                  >
                    清空重划
                  </button>
                  <button
                    type="button"
                    disabled={evaluateSlashMutation.isPending}
                    onClick={() =>
                      evaluateSlashMutation.mutate({
                        tokens: currentSlash.tokens,
                        userSplits,
                        aiChunks: currentSlash.aiChunks,
                        phrases: currentSlash.phrases
                      })
                    }
                    className="btn-primary"
                  >
                    {evaluateSlashMutation.isPending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                    <span>提交切分并核对</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div
                    className="rounded-2xl p-4 border space-y-2.5 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-strong)'
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="text-base font-bold px-2.5 py-0.5 rounded-lg"
                        style={{
                          backgroundColor:
                            slashResult.score >= 80
                              ? 'var(--accent-soft)'
                              : 'rgba(217, 119, 6, 0.16)',
                          color:
                            slashResult.score >= 80 ? 'var(--accent-primary)' : 'var(--tone-warn)'
                        }}
                      >
                        匹配度 {slashResult.score}%
                      </span>
                      <span className="text-muted">
                        参考边界命中 {slashResult.comparison.exactMatches}/
                        {slashResult.comparison.aiSplits}
                      </span>
                    </div>

                    <p className="text-sm text-primary m-0">{slashResult.summary}</p>

                    {slashResult.brokenPhrases.length > 0 && (
                      <div className="rounded-xl p-2.5 bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-300 space-y-1">
                        {slashResult.brokenPhrases.map((bp, i) => (
                          <div key={i} className="flex items-start gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>
                              误拆词组 <strong>“{bp.phrase}”</strong>：{bp.reason}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div
                      className="rounded-xl p-3 font-reading-serif text-sm"
                      style={{ backgroundColor: 'var(--bg-canvas)' }}
                    >
                      <span className="font-sans text-[11px] font-semibold text-muted mr-2">
                        参考意群：
                      </span>
                      {currentSlash.aiChunks
                        .map((c) => joinTokens(currentSlash.tokens.slice(c.start, c.end + 1)))
                        .join(' / ')}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setSlashResult(null);
                      setUserSplits([]);
                      if (slashIdx + 1 >= plan.slashItems.length) {
                        setStage('pacer');
                      } else {
                        setSlashIdx((i) => i + 1);
                      }
                    }}
                    className="btn-primary w-full py-2.5"
                  >
                    <span>
                      {slashIdx + 1 >= plan.slashItems.length
                        ? '进入最后一步：意群节奏视读 (Chunk Pacer)'
                        : '下一句切分练习'}
                    </span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* STAGE 3: Chunk Pacer (Anti-Backtracking Speed Spotlight) */}
          {stage === 'pacer' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    <Gauge className="w-4 h-4" />
                    <span>意群节奏视读（Chunk Pacer · 跟随亮块整块直读，不要回读）</span>
                  </div>
                  <div className="text-[11px] text-muted">
                    {plan.pacer.title} · 共 {plan.pacer.totalWords} 词 · 进度{' '}
                    {Math.min(pacerIdx + 1, plan.pacer.chunks.length)}/{plan.pacer.chunks.length} 意群
                  </div>
                </div>

                <div className="flex items-center gap-3 text-xs">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-secondary">
                    <input
                      type="checkbox"
                      checked={showPacerGloss}
                      onChange={(e) => setShowPacerGloss(e.target.checked)}
                      className="accent-teal-700 cursor-pointer"
                    />
                    <span>顺译提示</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-secondary">
                    <input
                      type="checkbox"
                      checked={speakPacer}
                      onChange={(e) => setSpeakPacer(e.target.checked)}
                      className="accent-teal-700 cursor-pointer"
                    />
                    <span>同步朗读</span>
                  </label>
                </div>
              </div>

              {/* Speed & Playback Bar */}
              <div
                className="rounded-2xl p-3.5 border flex flex-wrap items-center justify-between gap-4"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (pacerFinished) {
                        setPacerIdx(0);
                        setPacerFinished(false);
                        setPacerRunning(true);
                      } else {
                        setPacerRunning((r) => !r);
                      }
                    }}
                    className="btn-primary py-1.5 px-4 text-xs"
                  >
                    {pacerRunning ? (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        <span>暂停节奏</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>{pacerFinished ? '再练一遍' : pacerIdx > 0 ? '继续视读' : '开始节奏视读'}</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setPacerRunning(false);
                      setPacerFinished(false);
                      setPacerIdx(0);
                    }}
                    title="从头开始"
                    className="btn-secondary py-1.5 px-2.5 text-xs"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center gap-3 flex-1 min-w-[200px] max-w-xs">
                  <span className="text-xs font-semibold shrink-0">{wpm} WPM</span>
                  <input
                    type="range"
                    min={120}
                    max={360}
                    step={10}
                    value={wpm}
                    onChange={(e) => setWpm(Number(e.target.value))}
                    className="w-full accent-teal-700 cursor-pointer"
                  />
                </div>
              </div>

              {/* Chunk Pacer Spotlight Canvas */}
              <div
                className="rounded-2xl p-5 sm:p-7 border font-reading-serif text-lg sm:text-xl leading-loose space-y-5"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                {pacerParagraphs.map((para, pIdx) => (
                  <p key={pIdx} className="m-0">
                    {para.map(({ chunk, globalIdx }) => {
                      const isActive = !pacerFinished && globalIdx === pacerIdx;
                      const isIdleStart = !pacerRunning && pacerIdx === 0 && !pacerFinished;
                      return (
                        <span key={globalIdx} className="inline">
                          <span
                            onClick={() => {
                              setPacerIdx(globalIdx);
                              setPacerFinished(false);
                            }}
                            className="inline-block rounded-lg px-1.5 py-0.5 mr-1.5 mb-1 transition-all duration-150 cursor-pointer"
                            style={{
                              opacity: pacerFinished || isIdleStart ? 0.92 : isActive ? 1 : 0.3,
                              backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
                              borderBottom: isActive
                                ? '2px solid var(--accent-primary)'
                                : '2px solid transparent',
                              fontWeight: isActive ? 600 : 400
                            }}
                          >
                            {chunk.text}
                          </span>
                          {!chunk.paragraphEnd && (
                            <span
                              className="font-sans text-xs mr-1.5 select-none"
                              style={{
                                color: 'var(--chunk-delim)',
                                opacity: isActive ? 0.8 : 0.25
                              }}
                            >
                              /
                            </span>
                          )}
                        </span>
                      );
                    })}
                  </p>
                ))}
              </div>

              {/* Active chunk linear gloss helper */}
              {showPacerGloss && plan.pacer.chunks[pacerIdx]?.gloss && (
                <div
                  className="rounded-xl px-4 py-2.5 text-center text-sm font-medium"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    color: 'var(--accent-primary)'
                  }}
                >
                  当前意群顺译：{plan.pacer.chunks[pacerIdx].gloss}
                </div>
              )}

              <div className="flex justify-end pt-1">
                <button type="button" onClick={finishWorkout} className="btn-primary py-2.5 px-5">
                  <Sparkles className="w-4 h-4" />
                  <span>{pacerFinished ? '完成本次意群训练' : '结束视读并记录成绩'}</span>
                </button>
              </div>
            </div>
          )}

          {/* STAGE 4: Completion Summary */}
          {stage === 'summary' && (
            <div className="max-w-md mx-auto text-center py-6 space-y-6">
              <div
                className="w-16 h-16 rounded-2xl mx-auto flex items-center justify-center"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
              >
                <Sparkles className="w-8 h-8" />
              </div>

              <div className="space-y-1.5">
                <h3 className="text-2xl font-bold m-0">
                  {plan.kind === 'pre_reading' ? '阅读前意群热身完成！' : '今日意群训练已打卡！'}
                </h3>
                <p className="text-sm text-secondary m-0">
                  {plan.kind === 'pre_reading'
                    ? '大脑已切换至英文意群直读频道，现在进入正文会流畅许多。'
                    : savedOverview
                      ? `已连续打卡 ${savedOverview.currentStreak} 天，保持这种直读节奏！`
                      : '正在保存本次训练记录...'}
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                  <div className="text-[11px] text-muted">视读节奏</div>
                  <div className="text-xl font-bold mt-1" style={{ color: 'var(--accent-primary)' }}>
                    {wpm} <span className="text-xs font-normal">WPM</span>
                  </div>
                </div>
                <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                  <div className="text-[11px] text-muted">切分匹配</div>
                  <div className="text-xl font-bold mt-1">
                    {avgSlashAccuracy > 0 ? `${avgSlashAccuracy}%` : '--'}
                  </div>
                </div>
                <div className="rounded-2xl p-3.5" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                  <div className="text-[11px] text-muted">词组预热</div>
                  <div className="text-xl font-bold mt-1">{phrasesReviewed} 个</div>
                </div>
              </div>

              <button type="button" onClick={onClose} className="btn-primary w-full py-3">
                <span>
                  {plan.kind === 'pre_reading' ? '立即开始正文阅读 →' : '返回每日训练中心'}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
