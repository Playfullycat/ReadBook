import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_VOCAB_PROFILE,
  type ArticleStyle,
  type CefrLevel,
  type NovelGenre,
  type StudioWebImportResponse,
  type VocabProfile
} from '@readbook/shared';
import {
  Sparkles,
  BookOpen,
  FileText,
  GraduationCap,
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

export function StudioPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<'article' | 'novel'>('article');
  const [assessmentOpen, setAssessmentOpen] = useState(false);
  const [webAiTarget, setWebAiTarget] = useState<WebAiBridgeTarget | null>(null);

  const [profile, setProfile] = useState<VocabProfile>(DEFAULT_VOCAB_PROFILE);
  const [annotateChunks, setAnnotateChunks] = useState(true);

  const [topic, setTopic] = useState('');
  const [articleStyle, setArticleStyle] = useState<ArticleStyle>('story');
  const [articleWords, setArticleWords] = useState(450);

  const [novelGenre, setNovelGenre] = useState<NovelGenre>('mystery');
  const [novelTitle, setNovelTitle] = useState('');
  const [novelPremise, setNovelPremise] = useState('');
  const [targetChapters, setTargetChapters] = useState(6);
  const [wordsPerChapter, setWordsPerChapter] = useState(500);

  const [expandedBibleId, setExpandedBibleId] = useState<string | null>(null);
  const [continuingBookId, setContinuingBookId] = useState<string | null>(null);
  const [directionHints, setDirectionHints] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
    bookId?: string;
    chapterIndex?: number;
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
  }, [settingsQuery.data]);

  const saveProfileMutation = useMutation({
    mutationFn: api.updateVocabProfile,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
    }
  });

  const generateArticleMutation = useMutation({
    mutationFn: api.generateStudioArticle,
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      const phraseNote =
        res.usedReviewPhrases.length > 0
          ? `（已融入复习词组：${res.usedReviewPhrases.join('、')}）`
          : '';
      setFeedback({
        type: 'ok',
        text: `已生成《${res.book.title}》（${res.book.wordCount} 词）${phraseNote}`,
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

  const createNovelMutation = useMutation({
    mutationFn: api.createStudioNovel,
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      setFeedback({
        type: 'ok',
        text: `连载小说《${res.book.title}》第 1 章及 Story Bible 已创建完成！`,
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
        annotateChunks: true
      }),
    onMutate: ({ bookId }) => {
      setContinuingBookId(bookId);
      setFeedback(null);
    },
    onSuccess: (res) => {
      setContinuingBookId(null);
      queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      queryClient.invalidateQueries({ queryKey: ['book', res.book.id] });
      setDirectionHints((prev) => ({ ...prev, [res.book.id]: '' }));
      setFeedback({
        type: 'ok',
        text: `《${res.book.title}》已续写至第 ${res.newChapterIndex + 1} 章！`,
        bookId: res.book.id,
        chapterIndex: res.newChapterIndex
      });
    },
    onError: (err) => {
      setContinuingBookId(null);
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '续写下一章失败'
      });
    }
  });

  const updateProfileQuick = (patch: Partial<VocabProfile>) => {
    const next = { ...profile, ...patch };
    setProfile(next);
    saveProfileMutation.mutate(next);
  };

  const handleWebStudioCompleted = (res: StudioWebImportResponse) => {
    queryClient.invalidateQueries({ queryKey: ['studio-creations'] });
    queryClient.invalidateQueries({ queryKey: ['books'] });
    queryClient.invalidateQueries({ queryKey: ['book', res.book.id] });

    const phraseNote =
      res.usedReviewPhrases.length > 0
        ? `（已融入复习词组：${res.usedReviewPhrases.join('、')}）`
        : '';

    if (res.kind === 'article') {
      setTopic('');
      setFeedback({
        type: 'ok',
        text: `已导入《${res.book.title}》（${res.book.wordCount} 词）${phraseNote}`,
        bookId: res.book.id,
        chapterIndex: res.chapterIndex
      });
    } else if (res.kind === 'novel_create') {
      setNovelTitle('');
      setNovelPremise('');
      setFeedback({
        type: 'ok',
        text: `连载小说《${res.book.title}》第 1 章及 Story Bible 已导入完成！${phraseNote}`,
        bookId: res.book.id,
        chapterIndex: res.chapterIndex
      });
    } else {
      setDirectionHints((prev) => ({ ...prev, [res.book.id]: '' }));
      setFeedback({
        type: 'ok',
        text: `《${res.book.title}》已续写至第 ${res.chapterIndex + 1} 章！${phraseNote}`,
        bookId: res.book.id,
        chapterIndex: res.chapterIndex
      });
    }

    setWebAiTarget(null);
  };

  const creations = creationsQuery.data?.creations ?? [];
  const isGenerating = generateArticleMutation.isPending || createNovelMutation.isPending;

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
                annotateChunks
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

              <label className="inline-flex items-center gap-2 text-xs text-primary cursor-pointer">
                <input
                  type="checkbox"
                  checked={annotateChunks}
                  onChange={(e) => setAnnotateChunks(e.target.checked)}
                  className="accent-teal-700 w-4 h-4 cursor-pointer"
                />
                <span>生成后自动完成意群切分与词组标注（入库即秒开）</span>
              </label>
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
                        annotateChunks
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
              createNovelMutation.mutate({
                genre: novelGenre,
                title: novelTitle.trim(),
                premise: novelPremise.trim(),
                targetChapters,
                wordsPerChapter,
                cefrLevel: profile.cefrLevel,
                vocabSize: profile.vocabSize,
                targetUnknownRatio: profile.targetUnknownRatio,
                includeReviewPhrases: profile.includeReviewPhrases,
                annotateChunks
              });
            }}
            className="space-y-5"
          >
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

            <label className="inline-flex items-center gap-2 text-xs text-primary cursor-pointer">
              <input
                type="checkbox"
                checked={annotateChunks}
                onChange={(e) => setAnnotateChunks(e.target.checked)}
                className="accent-teal-700 w-4 h-4 cursor-pointer"
              />
              <span>自动为第一章完成意群切分与词组标注（生成即可直接意群阅读）</span>
            </label>

            <div className="flex flex-wrap items-center gap-2.5">
              <button type="submit" disabled={isGenerating} className="btn-primary py-2.5 px-6">
                {createNovelMutation.isPending ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在构建 Story Bible 并创作第 1 章...</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="w-4 h-4" />
                    <span>创建连载小说并生成第 1 章</span>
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
                      params: {
                        genre: novelGenre,
                        title: novelTitle.trim(),
                        premise: novelPremise.trim(),
                        targetChapters,
                        wordsPerChapter,
                        cefrLevel: profile.cefrLevel,
                        vocabSize: profile.vocabSize,
                        targetUnknownRatio: profile.targetUnknownRatio,
                        includeReviewPhrases: profile.includeReviewPhrases,
                        annotateChunks
                      }
                    },
                    onCompleted: handleWebStudioCompleted
                  });
                }}
                className="btn-secondary py-2.5 px-5"
              >
                <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                <span>网页 AI 免 Key 创建</span>
              </button>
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

            {feedback.bookId && (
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
              const bible = item.storyBible;
              const isExpanded = expandedBibleId === item.id;
              const isContinuing = continuingBookId === item.id;
              const hint = directionHints[item.id] ?? '';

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
                        {item.levelTag && (
                          <span
                            className="text-[10px] font-medium px-2 py-0.5 rounded-full text-secondary"
                            style={{ backgroundColor: 'var(--bg-subtle)' }}
                          >
                            {item.levelTag}
                          </span>
                        )}
                        <span className="text-[11px] text-muted">
                          已生成 {item.totalChapters} 章 · {item.wordCount.toLocaleString()} 词
                        </span>
                      </div>

                      <h3 className="font-reading-serif text-lg font-bold m-0">{item.title}</h3>
                      {item.description && (
                        <p className="text-xs text-secondary m-0 leading-relaxed">
                          {item.description}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isNovel && bible && (
                        <button
                          type="button"
                          onClick={() => setExpandedBibleId(isExpanded ? null : item.id)}
                          className="btn-secondary py-1.5 px-3 text-xs"
                        >
                          <Users className="w-3.5 h-3.5" />
                          <span>设定集</span>
                          {isExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => navigate(`/read/${item.id}/${item.lastChapterIndex}`)}
                        className="btn-primary py-1.5 px-3.5 text-xs"
                      >
                        <span>进入阅读</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {isNovel && bible && isExpanded && (
                    <div
                      className="rounded-xl p-4 border space-y-2.5 text-xs"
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
                      <div>
                        <span className="font-semibold text-secondary">前情摘要：</span>
                        <span className="text-secondary">{bible.storySummary}</span>
                      </div>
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
                          续写第 {item.totalChapters + 1} 章（点选建议剧情或自定义走向）：
                        </span>
                      </div>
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
                        <div className="flex items-center gap-2 shrink-0">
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
                                <span>正在续写第 {item.totalChapters + 1} 章...</span>
                              </>
                            ) : (
                              <>
                                <Wand2 className="w-3.5 h-3.5" />
                                <span>AI 续写第 {item.totalChapters + 1} 章</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            disabled={isContinuing}
                            onClick={() => {
                              setFeedback(null);
                              setWebAiTarget({
                                type: 'studio',
                                task: {
                                  kind: 'novel_continue',
                                  bookId: item.id,
                                  params: {
                                    directionHint: hint,
                                    annotateChunks
                                  }
                                },
                                onCompleted: handleWebStudioCompleted
                              });
                            }}
                            className="btn-secondary py-1.5 px-3 text-xs shrink-0"
                          >
                            <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                            <span>网页 AI 续写</span>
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
