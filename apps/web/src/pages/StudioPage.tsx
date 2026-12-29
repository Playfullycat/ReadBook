import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_VOCAB_PROFILE,
  type ArticleStyle,
  type CefrLevel,
  type CreateNovelInput,
  type NovelGenre,
  type StudioWebImportResponse,
  type VocabProfile
} from '@readbook/shared';
import {
  Sparkles,
  BookOpen,
  BookMarked,
  FileText,
  GraduationCap,
  ListChecks,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Users,
  Wand2
} from 'lucide-react';
import { api } from '../lib/api';
import { VocabAssessmentModal } from '../components/VocabAssessmentModal';
import { WebAiBridgeModal, type WebAiBridgeTarget } from '../components/WebAiBridgeModal';

const CEFR_MAP: Array<{ level: CefrLevel; label: string; words: number }> = [
  { level: 'A2', label: 'A2 · 2000词', words: 2000 },
  { level: 'B1', label: 'B1 · 4500词', words: 4500 },
  { level: 'B2', label: 'B2 · 6500词', words: 6500 },
  { level: 'C1', label: 'C1 · 9000词', words: 9000 },
  { level: 'C2', label: 'C2 · 12000词', words: 12000 }
];

const ARTICLE_STYLES: Array<{ id: ArticleStyle; label: string; desc: string }> = [
  { id: 'story', label: '叙事短篇', desc: '画面感强、带自然对话与转折' },
  { id: 'editorial', label: '外刊评论', desc: '类似经济学人 / 大西洋月刊风格' },
  { id: 'dialogue', label: '情景对话', desc: '地道高频口语词组与职场/生活交流' },
  { id: 'science', label: '科普随笔', desc: '认知心理、科技与商业洞察' }
];

const TOPIC_IDEAS = [
  'Why remote teams lose focus during long online meetings',
  'A quiet café in Kyoto where strangers trade handwritten notes',
  'How sleep resets working memory and language fluency',
  'Two software engineers debugging a mysterious midnight alert'
];

const NOVEL_GENRES: Array<{ id: NovelGenre; label: string; desc: string }> = [
  { id: 'mystery', label: '悬疑推理', desc: '层层线索、秘密日记与反转' },
  { id: 'scifi', label: '科幻冒险', desc: '近未来 AI、星际探索与抉择' },
  { id: 'workplace', label: '都市职场', desc: '真实团队博弈与地道商务表达' },
  { id: 'fantasy', label: '奇幻成长', desc: '异世界设定与温和升级冒险' },
  { id: 'historical', label: '历史传奇', desc: '古典年代与沉浸时代氛围' },
  { id: 'slice_of_life', label: '温暖治愈', desc: '日常羁绊、旅行与细腻生活感' }
];

function estimateVocabBudget(targetChapters: number, wordsPerChapter: number) {
  const perChapterNew = Math.max(5, Math.min(10, Math.round(wordsPerChapter / 65)));
  const perChapterRecycle = Math.max(3, Math.min(6, Math.round(perChapterNew * 0.6)));
  const totalCoreWords = Math.max(24, Math.min(120, Math.round(perChapterNew * targetChapters)));
  return { perChapterNew, perChapterRecycle, totalCoreWords };
}

export function StudioPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<'article' | 'novel'>('article');
  const [assessmentOpen, setAssessmentOpen] = useState(false);
  const [webAiTarget, setWebAiTarget] = useState<WebAiBridgeTarget | null>(null);

  const [profile, setProfile] = useState<VocabProfile>(DEFAULT_VOCAB_PROFILE);
  const [annotateChunks, setAnnotateChunks] = useState(true);
  const [autoPrefetchTts, setAutoPrefetchTts] = useState(false);
  const autoPrefetchTouchedRef = useRef(false);

  const [topic, setTopic] = useState('');
  const [articleStyle, setArticleStyle] = useState<ArticleStyle>('story');
  const [articleWords, setArticleWords] = useState(450);

  const [novelGenre, setNovelGenre] = useState<NovelGenre>('mystery');
  const [novelTitle, setNovelTitle] = useState('');
  const [novelPremise, setNovelPremise] = useState('');
  const [targetChapters, setTargetChapters] = useState(6);
  const [wordsPerChapter, setWordsPerChapter] = useState(500);

  const [expandedBibleId, setExpandedBibleId] = useState<string | null>(null);
  const [showDirectCreate, setShowDirectCreate] = useState(false);
  const [continuingBookIds, setContinuingBookIds] = useState<string[]>([]);
  const [directionHints, setDirectionHints] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
    bookId?: string;
    chapterIndex?: number;
    outlineBookId?: string;
  } | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: api.getSettings
  });

  const creationsQuery = useQuery({
    queryKey: ['studio-creations'],
    queryFn: api.listStudioCreations
  });

  useEffect(() => {
    if (settingsQuery.data?.vocabProfile) {
      setProfile(settingsQuery.data.vocabProfile);
    }
    if (settingsQuery.data?.tts && !autoPrefetchTouchedRef.current) {
      setAutoPrefetchTts(
        Boolean(
          settingsQuery.data.tts.autoPrefetchAfterAiWrite ||
            settingsQuery.data.tts.autoPrefetchChapter
        )
      );
    }
  }, [settingsQuery.data]);

  const isBrowserTts = (settingsQuery.data?.tts.provider ?? 'browser') === 'browser';

  const saveProfileMutation = useMutation({
    mutationFn: ({ next }: { next: VocabProfile; prev: VocabProfile }) =>
      api.updateVocabProfile(next),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err, { prev }) => {
      setProfile(prev);
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '保存词汇量画像失败'
      });
    }
  });

  const generateArticleMutation = useMutation({
    mutationFn: api.generateStudioArticle,
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] });
      const phraseNote =
        res.usedReviewPhrases.length > 0
          ? `（已融入复习词组：${res.usedReviewPhrases.join('、')}）`
          : '';
      const chunkNote = res.annotationQueued ? '（后台正在切分意群，可直接先开读）' : '';
      const ttsNote = res.ttsPrefetchStarted ? '（后台正在预合成整章 TTS 语音）' : '';
      setFeedback({
        type: 'ok',
        text: `已生成《${res.book.title}》（${res.book.wordCount} 词）${phraseNote}${chunkNote}${ttsNote}`,
        bookId: res.book.id,
        chapterIndex: 0
      });
      setTopic('');
    },
    onError: (err) => {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '生成文章失败'
      });
    }
  });

  const createNovelOutlineMutation = useMutation({
    mutationFn: api.createStudioNovelOutline,
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      const vocabCount = res.book.storyBible?.vocabSyllabus?.length ?? 0;
      setNovelTitle('');
      setNovelPremise('');
      setExpandedBibleId(res.book.id);
      setFeedback({
        type: 'ok',
        text: `《${res.book.title}》总控大纲与全书词表（${vocabCount} 词）已保存！下一步可立即逐章写作。`,
        outlineBookId: res.book.id
      });
    },
    onError: (err) => {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '生成总控大纲失败'
      });
    }
  });

  const createNovelMutation = useMutation({
    mutationFn: api.createStudioNovel,
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] });
      const chunkNote = res.annotationQueued ? '（后台正在切分第 1 章意群，可直接先开读）' : '';
      const ttsNote = res.ttsPrefetchStarted ? '（后台正在预合成第 1 章 TTS 语音）' : '';
      setFeedback({
        type: 'ok',
        text: `连载小说《${res.book.title}》第 1 章及 Story Bible 已创建完成！${chunkNote}${ttsNote}`,
        bookId: res.book.id,
        chapterIndex: 0
      });
      setNovelTitle('');
      setNovelPremise('');
    },
    onError: (err) => {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '创建小说失败'
      });
    }
  });

  const continueNovelMutation = useMutation({
    mutationFn: ({ bookId, directionHint }: { bookId: string; directionHint: string }) =>
      api.continueStudioNovel(bookId, {
        directionHint,
        annotateChunks,
        autoPrefetchTts
      }),
    onMutate: ({ bookId }) => {
      setContinuingBookIds((prev) => (prev.includes(bookId) ? prev : [...prev, bookId]));
      setFeedback(null);
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      queryClient.invalidateQueries({ queryKey: ['book', res.book.id] });
      queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] });
      setDirectionHints((prev) => ({ ...prev, [res.book.id]: '' }));
      const chunkNote = res.annotationQueued ? '（后台正在切分意群，可直接先开读）' : '';
      const ttsNote = res.ttsPrefetchStarted ? '（后台正在预合成整章 TTS 语音）' : '';
      setFeedback({
        type: 'ok',
        text:
          res.newChapterIndex === 0
            ? `《${res.book.title}》第 1 章已创作完成！${chunkNote}${ttsNote}`
            : `《${res.book.title}》已续写至第 ${res.newChapterIndex + 1} 章！${chunkNote}${ttsNote}`,
        bookId: res.book.id,
        chapterIndex: res.newChapterIndex
      });
    },
    onError: (err) => {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '续写下一章失败'
      });
    },
    onSettled: (_data, _err, { bookId }) => {
      setContinuingBookIds((prev) => prev.filter((id) => id !== bookId));
    }
  });

  const updateProfileQuick = (patch: Partial<VocabProfile>) => {
    const prev = profile;
    const next = { ...prev, ...patch };
    setProfile(next);
    saveProfileMutation.mutate({ next, prev });
  };

  const buildNovelInput = (): CreateNovelInput => ({
    genre: novelGenre,
    title: novelTitle.trim(),
    premise: novelPremise.trim(),
    targetChapters,
    wordsPerChapter,
    cefrLevel: profile.cefrLevel,
    vocabSize: profile.vocabSize,
    targetUnknownRatio: profile.targetUnknownRatio,
    includeReviewPhrases: profile.includeReviewPhrases,
    annotateChunks,
    autoPrefetchTts
  });

  const handleWebStudioCompleted = (res: StudioWebImportResponse) => {
    queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
    queryClient.invalidateQueries({ queryKey: ['books'] });
    queryClient.invalidateQueries({ queryKey: ['book', res.book.id] });

    const phraseNote =
      res.usedReviewPhrases.length > 0
        ? `（已命中目标/复习词：${res.usedReviewPhrases.join('、')}）`
        : '';
    const importedChapter = res.book.chapters[res.chapterIndex];
    const preprocessedNote =
      importedChapter?.analysisStatus === 'done' ? '（已完成意群、词组与译文预处理）' : '';
    const ttsNote = res.ttsPrefetchStarted ? '（后台正在预合成整章 TTS 语音）' : '';

    if (res.kind === 'article') {
      setTopic('');
      setFeedback({
        type: 'ok',
        text: `已导入《${res.book.title}》（${res.book.wordCount} 词）${preprocessedNote}${phraseNote}${ttsNote}`,
        bookId: res.book.id,
        chapterIndex: res.chapterIndex
      });
    } else if (res.kind === 'novel_outline') {
      const vocabCount = res.book.storyBible?.vocabSyllabus?.length ?? 0;
      setNovelTitle('');
      setNovelPremise('');
      setExpandedBibleId(res.book.id);
      setFeedback({
        type: 'ok',
        text: `《${res.book.title}》总控大纲与全书词表（${vocabCount} 词）已保存！下一步可立即逐章写作。`,
        outlineBookId: res.book.id
      });
    } else if (res.kind === 'novel_create') {
      setNovelTitle('');
      setNovelPremise('');
      setFeedback({
        type: 'ok',
        text: `连载小说《${res.book.title}》第 1 章及 Story Bible 已导入完成！${preprocessedNote}${phraseNote}${ttsNote}`,
        bookId: res.book.id,
        chapterIndex: res.chapterIndex
      });
    } else {
      setDirectionHints((prev) => ({ ...prev, [res.book.id]: '' }));
      setFeedback({
        type: 'ok',
        text:
          res.chapterIndex === 0
            ? `《${res.book.title}》第 1 章已导入完成！${preprocessedNote}${phraseNote}${ttsNote}`
            : `《${res.book.title}》已续写至第 ${res.chapterIndex + 1} 章！${preprocessedNote}${phraseNote}${ttsNote}`,
        bookId: res.book.id,
        chapterIndex: res.chapterIndex
      });
    }

    setWebAiTarget(null);
  };

  const openWebChapterWriter = (bookId: string, directionHint: string) => {
    setFeedback(null);
    setWebAiTarget({
      type: 'studio',
      task: {
        kind: 'novel_continue',
        bookId,
        params: {
          directionHint,
          annotateChunks,
          autoPrefetchTts
        }
      },
      onCompleted: handleWebStudioCompleted
    });
  };

  const creations = creationsQuery.data?.creations ?? [];
  const isGenerating =
    generateArticleMutation.isPending ||
    createNovelOutlineMutation.isPending ||
    createNovelMutation.isPending;
  const vocabBudget = estimateVocabBudget(targetChapters, wordsPerChapter);

  return (
    <div className="space-y-7 pb-12">
      <header className="space-y-1.5">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">AI 分级文章与连载小说工坊</h1>
        <p className="text-sm text-secondary">
          根据你的个人词汇量画像（i+1 可理解输入）定制英文文章或长篇连载小说，生成后自动附带意群切分与词组标注。
        </p>
      </header>

      <section className="surface-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
            >
              <GraduationCap className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold">
                当前创作难度校准：CEFR {profile.cefrLevel} · 约 {profile.vocabSize.toLocaleString()} 词
              </div>
              <div className="text-xs text-muted">
                目标生词率 {profile.targetUnknownRatio}%（i+1 舒适区）·{' '}
                {profile.includeReviewPhrases ? '自动融入词组本待复习表达' : '暂不强制融入词组本'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setAssessmentOpen(true)}
            className="btn-secondary text-xs"
          >
            <GraduationCap className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
            <span>2 分钟词汇量快测</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {CEFR_MAP.map((c) => {
            const active = profile.cefrLevel === c.level;
            return (
              <button
                key={c.level}
                type="button"
                onClick={() =>
                  updateProfileQuick({ cefrLevel: c.level, vocabSize: c.words })
                }
                className="px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                style={{
                  borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                  color: active ? 'var(--accent-primary)' : 'var(--text-secondary)'
                }}
              >
                {c.label}
              </button>
            );
          })}

          <label className="inline-flex items-center gap-1.5 text-xs text-secondary ml-auto cursor-pointer">
            <input
              type="checkbox"
              checked={profile.includeReviewPhrases}
              onChange={(e) =>
                updateProfileQuick({ includeReviewPhrases: e.target.checked })
              }
              className="accent-teal-700 w-4 h-4 cursor-pointer"
            />
            <span>自然融入词组本待复习词组</span>
          </label>
        </div>
      </section>

      <section className="surface-card rounded-2xl p-6 space-y-5">
        <div
          className="grid grid-cols-2 gap-1.5 p-1 rounded-xl max-w-md"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          <button
            type="button"
            onClick={() => {
              setTab('article');
              setFeedback(null);
            }}
            className="flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-semibold cursor-pointer transition-colors"
            style={
              tab === 'article'
                ? {
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--accent-primary)',
                    boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                  }
                : { color: 'var(--text-secondary)' }
            }
          >
            <FileText className="w-4 h-4" />
            <span>专题文章生成</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTab('novel');
              setFeedback(null);
            }}
            className="flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-semibold cursor-pointer transition-colors"
            style={
              tab === 'novel'
                ? {
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--accent-primary)',
                    boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                  }
                : { color: 'var(--text-secondary)' }
            }
          >
            <BookOpen className="w-4 h-4" />
            <span>连载小说工坊</span>
          </button>
        </div>

        {tab === 'article' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!topic.trim()) return;
              setFeedback(null);
              generateArticleMutation.mutate({
                topic: topic.trim(),
                style: articleStyle,
                wordCount: articleWords,
                cefrLevel: profile.cefrLevel,
                vocabSize: profile.vocabSize,
                targetUnknownRatio: profile.targetUnknownRatio,
                includeReviewPhrases: profile.includeReviewPhrases,
                annotateChunks,
                autoPrefetchTts
              });
            }}
            className="space-y-5"
          >
            <div className="space-y-2">
              <label htmlFor="studio-topic" className="block text-xs font-semibold text-secondary">
                文章主题或想法（中英文皆可）
              </label>
              <input
                id="studio-topic"
                type="text"
                required
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="例如：一次硅谷创业团队如何用深度工作拯救濒临延期的项目..."
                className="input-editorial"
              />
              <div className="flex flex-wrap gap-1.5 pt-1">
                {TOPIC_IDEAS.map((idea) => (
                  <button
                    key={idea}
                    type="button"
                    onClick={() => setTopic(idea)}
                    className="text-[11px] px-2.5 py-1 rounded-full border text-secondary hover:text-primary cursor-pointer transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)'
                    }}
                  >
                    {idea}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {ARTICLE_STYLES.map((st) => {
                const active = articleStyle === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setArticleStyle(st.id)}
                    className="text-left rounded-xl p-3 border cursor-pointer transition-colors"
                    style={{
                      borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                    }}
                  >
                    <div className="text-xs font-bold">{st.label}</div>
                    <div className="text-[11px] text-muted mt-0.5">{st.desc}</div>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-secondary font-medium">目标篇幅：</span>
                {[300, 450, 700, 1000].map((wc) => (
                  <button
                    key={wc}
                    type="button"
                    onClick={() => setArticleWords(wc)}
                    className="px-2.5 py-1 rounded-lg border cursor-pointer font-medium"
                    style={{
                      borderColor:
                        articleWords === wc ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor:
                        articleWords === wc ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                    }}
                  >
                    {wc} 词
                  </button>
                ))}
              </div>

              <div className="flex flex-col gap-2">
                <label className="inline-flex items-center gap-2 text-xs text-primary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={annotateChunks}
                    onChange={(e) => setAnnotateChunks(e.target.checked)}
                    className="accent-teal-700 w-4 h-4 cursor-pointer"
                  />
                  <span>生成后自动完成意群切分与词组标注（入库即秒开）</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs text-primary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoPrefetchTts}
                    onChange={(e) => {
                      autoPrefetchTouchedRef.current = true;
                      setAutoPrefetchTts(e.target.checked);
                    }}
                    className="accent-teal-700 w-4 h-4 cursor-pointer"
                  />
                  <span>
                    写完后自动后台预合成整章 TTS 音频
                    {isBrowserTts && (
                      <span className="text-[11px] text-muted ml-1">
                        （当前为浏览器语音，需在设置中选用在线引擎生效）
                      </span>
                    )}
                  </span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                disabled={isGenerating || !topic.trim()}
                className="btn-primary py-2.5 px-6"
              >
                {generateArticleMutation.isPending ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>AI 正在按 {profile.cefrLevel} 难度创作并标注意群...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>生成分级文章并加入书架</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={isGenerating || !topic.trim()}
                onClick={() => {
                  setFeedback(null);
                  setWebAiTarget({
                    type: 'studio',
                    task: {
                      kind: 'article',
                      params: {
                        topic: topic.trim(),
                        style: articleStyle,
                        wordCount: articleWords,
                        cefrLevel: profile.cefrLevel,
                        vocabSize: profile.vocabSize,
                        targetUnknownRatio: profile.targetUnknownRatio,
                        includeReviewPhrases: profile.includeReviewPhrases,
                        annotateChunks,
                        autoPrefetchTts
                      }
                    },
                    onCompleted: handleWebStudioCompleted
                  });
                }}
                className="btn-secondary py-2.5 px-5"
              >
                <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                <span>网页 AI 免 Key 生成</span>
              </button>
            </div>
          </form>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setFeedback(null);
              createNovelOutlineMutation.mutate(buildNovelInput());
            }}
            className="space-y-5"
          >
            <div
              className="rounded-xl p-3.5 border text-xs leading-relaxed space-y-1"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--border-subtle)'
              }}
            >
              <div className="font-bold flex items-center gap-1.5" style={{ color: 'var(--accent-primary)' }}>
                <ListChecks className="w-4 h-4 shrink-0" />
                <span>推荐两步法连载：先锁总控大纲与词表，再逐章精写</span>
              </div>
              <p className="m-0 text-secondary">
                <strong>第 1 步</strong>：1 次调用锁定全书人物、分章总控大纲（每章 3–4 个关键事件）与间隔重复目标词表（按章数和字数自动配额，每章约 8–15 个目标词）；
                <strong>第 2 步</strong>：每次精写 1 章（约 400–600 词），自动带入本章事件与新词/复现词，并同步产出 3–7 词意群切分、词组、译文与语法预处理。
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-secondary">选择小说题材</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {NOVEL_GENRES.map((g) => {
                  const active = novelGenre === g.id;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => setNovelGenre(g.id)}
                      className="text-left rounded-xl p-3 border cursor-pointer transition-colors"
                      style={{
                        borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                        backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                      }}
                    >
                      <div className="text-xs font-bold">{g.label}</div>
                      <div className="text-[11px] text-muted mt-0.5">{g.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="grid sm:grid-cols-3 gap-3.5">
                <div className="space-y-1.5">
                  <label htmlFor="novel-title" className="block text-xs font-medium text-secondary">
                    书名（选填，留空由 AI 取名）
                  </label>
                  <input
                    id="novel-title"
                    type="text"
                    value={novelTitle}
                    onChange={(e) => setNovelTitle(e.target.value)}
                    placeholder="留空自动构思"
                    className="input-editorial"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="novel-chapters" className="block text-xs font-medium text-secondary">
                    计划连载章数：{targetChapters} 章
                  </label>
                  <input
                    id="novel-chapters"
                    type="range"
                    min={3}
                    max={15}
                    value={targetChapters}
                    onChange={(e) => setTargetChapters(Number(e.target.value))}
                    className="w-full accent-teal-700 cursor-pointer mt-2"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="novel-words" className="block text-xs font-medium text-secondary">
                    每章约 {wordsPerChapter} 词
                  </label>
                  <input
                    id="novel-words"
                    type="range"
                    min={300}
                    max={1000}
                    step={100}
                    value={wordsPerChapter}
                    onChange={(e) => setWordsPerChapter(Number(e.target.value))}
                    className="w-full accent-teal-700 cursor-pointer mt-2"
                  />
                </div>
              </div>

              <div
                className="rounded-xl px-3.5 py-2 border text-xs flex flex-wrap items-center gap-2"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <BookMarked className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                <span className="text-secondary">
                  预计规划全书约 <strong className="text-primary">{vocabBudget.totalCoreWords}</strong> 个核心目标词 · 每章引入{' '}
                  <strong className="text-primary">{vocabBudget.perChapterNew}</strong> 词 + 复现{' '}
                  <strong className="text-primary">{vocabBudget.perChapterRecycle}</strong> 词
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="novel-premise" className="block text-xs font-medium text-secondary">
                主角设定或世界观构想（选填，留空让 AI 自由原创）
              </label>
              <textarea
                id="novel-premise"
                rows={3}
                value={novelPremise}
                onChange={(e) => setNovelPremise(e.target.value)}
                placeholder="例如：一名在伦敦旧书店实习的年轻修复师，在一本 1920 年的笔记本里发现神秘线索..."
                className="input-editorial resize-none"
              />
            </div>

            <div className="flex flex-col gap-2">
              <label className="inline-flex items-center gap-2 text-xs text-primary cursor-pointer">
                <input
                  type="checkbox"
                  checked={annotateChunks}
                  onChange={(e) => setAnnotateChunks(e.target.checked)}
                  className="accent-teal-700 w-4 h-4 cursor-pointer"
                />
                <span>写作章节时自动完成 3–7 词意群切分、词组、译文与语法预处理（生成即秒开）</span>
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-primary cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoPrefetchTts}
                  onChange={(e) => {
                    autoPrefetchTouchedRef.current = true;
                    setAutoPrefetchTts(e.target.checked);
                  }}
                  className="accent-teal-700 w-4 h-4 cursor-pointer"
                />
                <span>
                  写完章节后自动后台预合成整章 TTS 音频
                  {isBrowserTts && (
                    <span className="text-[11px] text-muted ml-1">
                      （当前为浏览器语音，需在设置中选用在线引擎生效）
                    </span>
                  )}
                </span>
              </label>
            </div>

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => {
                    setFeedback(null);
                    setWebAiTarget({
                      type: 'studio',
                      task: {
                        kind: 'novel_outline',
                        params: buildNovelInput()
                      },
                      onCompleted: handleWebStudioCompleted
                    });
                  }}
                  className="btn-primary py-2.5 px-5"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>第 1 步：网页 AI 定总控大纲与词表（免 Key 推荐）</span>
                </button>

                <button type="submit" disabled={isGenerating} className="btn-secondary py-2.5 px-5">
                  {createNovelOutlineMutation.isPending ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>正在生成总控大纲与词表...</span>
                    </>
                  ) : (
                    <>
                      <ListChecks className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                      <span>第 1 步：API 定总控大纲</span>
                    </>
                  )}
                </button>
              </div>

              <div className="space-y-2 pt-0.5">
                <button
                  type="button"
                  aria-expanded={showDirectCreate}
                  onClick={() => setShowDirectCreate((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-primary cursor-pointer transition-colors"
                >
                  {showDirectCreate ? (
                    <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>
                    {showDirectCreate
                      ? '收起一步快速成章模式（跳过总大纲直接写第 1 章）'
                      : '展开一步快速成章模式（跳过总大纲直接写第 1 章）'}
                  </span>
                </button>

                {showDirectCreate && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    <button
                      type="button"
                      disabled={isGenerating}
                      onClick={() => {
                        setFeedback(null);
                        createNovelMutation.mutate(buildNovelInput());
                      }}
                      className="btn-secondary py-1.5 px-3 text-xs"
                    >
                      {createNovelMutation.isPending ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>正在一步创建并写第 1 章...</span>
                        </>
                      ) : (
                        <>
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>直接一步创建 + 第 1 章（API）</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={isGenerating}
                      onClick={() => {
                        setFeedback(null);
                        setWebAiTarget({
                          type: 'studio',
                          task: {
                            kind: 'novel_create',
                            params: buildNovelInput()
                          },
                          onCompleted: handleWebStudioCompleted
                        });
                      }}
                      className="btn-secondary py-1.5 px-3 text-xs"
                    >
                      <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                      <span>直接一步创建 + 第 1 章（网页 AI）</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </form>
        )}

        {feedback && (
          <div
            className={`rounded-xl p-4 border flex flex-wrap items-center justify-between gap-3 text-xs ${
              feedback.type === 'ok'
                ? 'border-teal-700/30 bg-teal-700/10'
                : 'border-red-500/30 bg-red-500/10 text-red-700'
            }`}
          >
            <div className="flex items-center gap-2 font-medium">
              {feedback.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
              )}
              <span>{feedback.text}</span>
            </div>

            {feedback.outlineBookId && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openWebChapterWriter(feedback.outlineBookId!, '')}
                  className="btn-primary py-1.5 px-3.5 text-xs"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>立即写第 1 章（网页 AI 免 Key）</span>
                </button>
                <button
                  type="button"
                  disabled={continuingBookIds.includes(feedback.outlineBookId)}
                  onClick={() =>
                    continueNovelMutation.mutate({
                      bookId: feedback.outlineBookId!,
                      directionHint: ''
                    })
                  }
                  className="btn-secondary py-1.5 px-3 text-xs"
                >
                  {continuingBookIds.includes(feedback.outlineBookId) ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="w-3.5 h-3.5" />
                  )}
                  <span>API 写第 1 章</span>
                </button>
              </div>
            )}

            {feedback.bookId && !feedback.outlineBookId && (
              <button
                type="button"
                onClick={() => navigate(`/read/${feedback.bookId}/${feedback.chapterIndex ?? 0}`)}
                className="btn-primary py-1.5 px-3.5 text-xs"
              >
                <span>立即进入意群阅读</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}

            {feedback.type === 'err' && feedback.text.includes('系统设置') && (
              <Link
                to="/settings"
                className="font-semibold underline"
                style={{ color: 'var(--accent-primary)' }}
              >
                去配置 AI →
              </Link>
            )}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold m-0">我的 AI 创作与连载（{creations.length}）</h2>
          <Link to="/" className="text-xs no-underline hover:underline" style={{ color: 'var(--accent-primary)' }}>
            在书架中查看全部 →
          </Link>
        </div>

        {creationsQuery.isLoading ? (
          <div className="flex items-center gap-2 text-xs text-secondary py-6">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>加载创作列表...</span>
          </div>
        ) : creations.length === 0 ? (
          <div className="surface-card rounded-2xl p-8 text-center text-xs text-muted">
            还没有 AI 生成的文章或连载小说，在上方选一个主题或题材试着生成你的第一篇吧！
          </div>
        ) : (
          <div className="space-y-4">
            {creations.map((item) => {
              const isNovel = item.sourceType === 'ai_novel';
              const isOutlineOnly = isNovel && item.totalChapters === 0;
              const bible = item.storyBible;
              const isExpanded = expandedBibleId === item.id;
              const isContinuing = continuingBookIds.includes(item.id);
              const hint = directionHints[item.id] ?? '';
              const nextNum = item.totalChapters + 1;
              const nextChapterPlan = bible?.chapterPlans?.find((p) => p.chapter === nextNum);
              const nextNewVocab =
                bible?.vocabSyllabus?.filter((v) => v.introduceChapter === nextNum) ?? [];
              const nextRecycleVocab =
                bible?.vocabSyllabus?.filter((v) => v.recycleChapters.includes(nextNum)) ?? [];
              const hasStructuredPlan =
                Boolean(bible?.chapterPlans?.length) || Boolean(bible?.vocabSyllabus?.length);

              return (
                <article
                  key={item.id}
                  className="surface-card rounded-2xl p-5 space-y-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                          style={
                            isNovel
                              ? { backgroundColor: 'var(--phrase-bg)', color: 'var(--phrase-border)' }
                              : { backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }
                          }
                        >
                          {isNovel ? 'AI 连载小说' : 'AI 分级文章'}
                        </span>
                        {isOutlineOnly && (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full text-[color:var(--tone-warn)] bg-amber-500/15">
                            已定总控大纲 · 待写第 1 章
                          </span>
                        )}
                        {item.levelTag && (
                          <span
                            className="text-[10px] font-medium px-2 py-0.5 rounded-full text-secondary"
                            style={{ backgroundColor: 'var(--bg-subtle)' }}
                          >
                            {item.levelTag}
                          </span>
                        )}
                        <span className="text-[11px] text-muted">
                          {isOutlineOnly
                            ? `0 / ${bible?.targetChapters ?? 0} 章`
                            : isNovel && bible?.targetChapters
                              ? `已生成 ${item.totalChapters} / ${bible.targetChapters} 章 · ${item.wordCount.toLocaleString()} 词`
                              : `已生成 ${item.totalChapters} 章 · ${item.wordCount.toLocaleString()} 词`}
                        </span>
                      </div>

                      <h3 className="font-reading-serif text-lg font-bold m-0">{item.title}</h3>
                      {item.description && (
                        <p className="text-xs text-secondary m-0 leading-relaxed">
                          {item.description}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isNovel && bible && (
                        <button
                          type="button"
                          onClick={() => setExpandedBibleId(isExpanded ? null : item.id)}
                          className="btn-secondary py-1.5 px-3 text-xs"
                        >
                          {hasStructuredPlan ? (
                            <ListChecks className="w-3.5 h-3.5" />
                          ) : (
                            <Users className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {isOutlineOnly
                              ? isExpanded
                                ? '收起大纲与词表'
                                : '展开大纲与词表'
                              : hasStructuredPlan
                                ? '大纲与设定集'
                                : '设定集'}
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                      {!isOutlineOnly && (
                        <button
                          type="button"
                          onClick={() => navigate(`/read/${item.id}/${item.lastChapterIndex}`)}
                          className="btn-primary py-1.5 px-3.5 text-xs"
                        >
                          <span>进入阅读</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {isNovel && bible && isExpanded && (
                    <div
                      className="rounded-xl p-4 border space-y-3.5 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)'
                      }}
                    >
                      {bible.setting && (
                        <div>
                          <span className="font-semibold text-secondary">世界观背景：</span>
                          <span>{bible.setting}</span>
                        </div>
                      )}
                      {bible.characters.length > 0 && (
                        <div className="space-y-1">
                          <div className="font-semibold text-secondary">核心人物：</div>
                          <div className="flex flex-wrap gap-2">
                            {bible.characters.map((ch, idx) => (
                              <span
                                key={idx}
                                className="px-2.5 py-1 rounded-lg border"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)'
                                }}
                              >
                                <strong>{ch.name}</strong> ({ch.role}) · {ch.traits}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                      {bible.storySummary && (
                        <div>
                          <span className="font-semibold text-secondary">前情摘要：</span>
                          <span className="text-secondary">{bible.storySummary}</span>
                        </div>
                      )}
                      {bible.lastChapterSummary &&
                        bible.lastChapterSummary !== bible.storySummary && (
                          <div>
                            <span className="font-semibold text-secondary">上一章回顾：</span>
                            <span className="text-secondary">{bible.lastChapterSummary}</span>
                          </div>
                        )}

                      {bible.chapterPlans && bible.chapterPlans.length > 0 && (
                        <div className="space-y-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                          <div className="font-semibold text-secondary">
                            全书分章总控大纲（共 {bible.chapterPlans.length} 章）
                          </div>
                          <div className="space-y-2">
                            {bible.chapterPlans.map((plan) => {
                              const status =
                                plan.chapter <= item.totalChapters
                                  ? 'written'
                                  : plan.chapter === nextNum
                                    ? 'next'
                                    : 'pending';
                              return (
                                <div
                                  key={plan.chapter}
                                  className="rounded-lg p-2.5 border space-y-1"
                                  style={{
                                    backgroundColor: 'var(--bg-surface)',
                                    borderColor:
                                      status === 'next'
                                        ? 'var(--accent-primary)'
                                        : 'var(--border-subtle)'
                                  }}
                                >
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <div className="font-semibold text-primary">
                                      第 {plan.chapter} 章 · {plan.title}
                                    </div>
                                    <span
                                      className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                                      style={
                                        status === 'written'
                                          ? {
                                              backgroundColor: 'var(--accent-soft)',
                                              color: 'var(--accent-primary)'
                                            }
                                          : status === 'next'
                                            ? {
                                                backgroundColor: 'var(--phrase-bg)',
                                                color: 'var(--tone-warn)'
                                              }
                                            : {
                                                backgroundColor: 'var(--bg-subtle)',
                                                color: 'var(--text-muted)'
                                              }
                                      }
                                    >
                                      {status === 'written'
                                        ? '已写'
                                        : status === 'next'
                                          ? '下一章'
                                          : '待写'}
                                    </span>
                                  </div>
                                  {plan.events.length > 0 && (
                                    <ol className="m-0 pl-4 space-y-0.5 text-[11px] text-secondary leading-relaxed list-decimal">
                                      {plan.events.map((ev, evIdx) => (
                                        <li key={evIdx}>{ev}</li>
                                      ))}
                                    </ol>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {bible.vocabSyllabus && bible.vocabSyllabus.length > 0 && (
                        <div className="space-y-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                          <div className="font-semibold text-secondary">
                            全书目标词表 · 共 {bible.vocabSyllabus.length} 词
                          </div>
                          <div className="max-h-56 overflow-y-auto pr-1 grid sm:grid-cols-2 gap-1.5">
                            {bible.vocabSyllabus.map((v, idx) => (
                              <div
                                key={`${v.word}-${idx}`}
                                className="rounded-lg px-2.5 py-1.5 border flex items-start justify-between gap-2"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)'
                                }}
                              >
                                <div className="min-w-0">
                                  <span lang="en" className="font-semibold text-primary">
                                    {v.word}
                                  </span>
                                  <span className="text-secondary"> · {v.meaning}</span>
                                </div>
                                <div className="flex flex-wrap items-center justify-end gap-1 shrink-0 text-[10px]">
                                  <span
                                    className="px-1.5 py-0.5 rounded font-medium"
                                    style={{
                                      backgroundColor: 'var(--accent-soft)',
                                      color: 'var(--accent-primary)'
                                    }}
                                  >
                                    Ch.{v.introduceChapter}引入
                                  </span>
                                  {v.recycleChapters.length > 0 && (
                                    <span
                                      className="px-1.5 py-0.5 rounded text-muted"
                                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                                    >
                                      Ch.{v.recycleChapters.join(',')}复现
                                    </span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {isNovel && bible && (
                    <div
                      className="rounded-xl p-3.5 border space-y-2.5"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)'
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-secondary">
                          {isOutlineOnly
                            ? '第 2 步 · 写第 1 章（自动带入总纲事件与本章目标词）'
                            : `续写第 ${nextNum} 章（点选建议剧情或自定义走向）：`}
                        </span>
                      </div>

                      {(nextChapterPlan || nextNewVocab.length > 0 || nextRecycleVocab.length > 0) && (
                        <div
                          className="rounded-lg px-3 py-2 border text-[11px] space-y-1"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)'
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-primary">
                              {nextChapterPlan
                                ? `第 ${nextNum} 章计划：${nextChapterPlan.title}`
                                : `第 ${nextNum} 章目标词排期`}
                            </span>
                            {(nextNewVocab.length > 0 || nextRecycleVocab.length > 0) && (
                              <span
                                className="px-2 py-0.5 rounded-full font-medium"
                                style={{
                                  backgroundColor: 'var(--accent-soft)',
                                  color: 'var(--accent-primary)'
                                }}
                              >
                                本章新词 {nextNewVocab.length} 个 · 复现词 {nextRecycleVocab.length} 个
                              </span>
                            )}
                          </div>
                          {nextChapterPlan && nextChapterPlan.events.length > 0 && (
                            <p className="m-0 text-secondary leading-relaxed">
                              {nextChapterPlan.events.join(' · ')}
                            </p>
                          )}
                        </div>
                      )}

                      {bible.nextPlotHooks.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {bible.nextPlotHooks.map((hook, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() =>
                                setDirectionHints((prev) => ({ ...prev, [item.id]: hook }))
                              }
                              className="text-[11px] px-2.5 py-1 rounded-full border cursor-pointer transition-colors"
                              style={{
                                borderColor:
                                  hint === hook ? 'var(--accent-primary)' : 'var(--border-strong)',
                                backgroundColor:
                                  hint === hook ? 'var(--accent-soft)' : 'var(--bg-surface)',
                                color:
                                  hint === hook ? 'var(--accent-primary)' : 'var(--text-secondary)'
                              }}
                            >
                              {hook}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          value={hint}
                          onChange={(e) =>
                            setDirectionHints((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder="留空按大纲自然推进，或输入你想看的剧情转折..."
                          className="input-editorial py-1.5 text-xs flex-1"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isContinuing}
                            onClick={() =>
                              continueNovelMutation.mutate({
                                bookId: item.id,
                                directionHint: hint
                              })
                            }
                            className="btn-primary py-1.5 px-4 text-xs shrink-0"
                          >
                            {isContinuing ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>
                                  {isOutlineOnly
                                    ? '正在写第 1 章...'
                                    : `正在续写第 ${nextNum} 章...`}
                                </span>
                              </>
                            ) : (
                              <>
                                <Wand2 className="w-3.5 h-3.5" />
                                <span>
                                  {isOutlineOnly ? 'AI 写第 1 章' : `AI 续写第 ${nextNum} 章`}
                                </span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            disabled={isContinuing}
                            onClick={() => openWebChapterWriter(item.id, hint)}
                            className="btn-secondary py-1.5 px-3 text-xs shrink-0"
                          >
                            <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                            <span>{isOutlineOnly ? '网页 AI 写第 1 章' : '网页 AI 续写'}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <VocabAssessmentModal
        open={assessmentOpen}
        onClose={() => setAssessmentOpen(false)}
        onApplied={(updatedProfile) => setProfile(updatedProfile)}
      />

      <WebAiBridgeModal target={webAiTarget} onClose={() => setWebAiTarget(null)} />
    </div>
  );
}
