import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BookSourceType,
  BookSummary,
  PreprocessJobSummary,
  PreprocessScope
} from '@readbook/shared';
import {
  Plus,
  BookOpen,
  Search,
  Sparkles,
  Trash2,
  Pencil,
  Loader2,
  FileText,
  Layers,
  Clock,
  Check,
  X,
  Pause,
  Play,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Zap
} from 'lucide-react';
import { api } from '../lib/api';
import { usePreprocessEvents } from '../hooks/usePreprocessEvents';
import { useOverlayLayer } from '../hooks/useOverlayLayer';
import { ImportBookModal } from '../components/ImportBookModal';

const SOURCE_LABELS: Record<BookSourceType, { label: string; tone: string }> = {
  epub: { label: 'EPUB', tone: '#0f766e' },
  txt: { label: 'TXT', tone: '#1d4ed8' },
  md: { label: 'Markdown', tone: '#7c3aed' },
  paste: { label: '摘录粘贴', tone: '#b45309' },
  ai_article: { label: 'AI 文章', tone: '#059669' },
  ai_novel: { label: 'AI 连载', tone: '#be185d' }
};

const ORIGIN_LABELS: Record<BookSourceType, string> = {
  epub: '本地电子书',
  txt: '本地导入',
  md: '本地导入',
  paste: '手动摘录',
  ai_article: 'AI 专题文章',
  ai_novel: 'AI 连载小说'
};

function formatWordCount(words: number): string {
  if (words >= 10000) {
    return `${(words / 1000).toFixed(1)}k 词`;
  }
  return `${words.toLocaleString()} 词`;
}

export function LibraryPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  usePreprocessEvents(true);

  const [importOpen, setImportOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingBook, setEditingBook] = useState<BookSummary | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editAuthor, setEditAuthor] = useState('');
  const [deletingBookId, setDeletingBookId] = useState<string | null>(null);

  const [preprocessTarget, setPreprocessTarget] = useState<BookSummary | null>(null);
  const [ppMode, setPpMode] = useState<'light' | 'standard' | 'deep'>('standard');
  const [ppScope, setPpScope] = useState<PreprocessScope>('all');
  const [ppFirstN, setPpFirstN] = useState(3);
  const [actionError, setActionError] = useState<string | null>(null);

  const booksQuery = useQuery({
    queryKey: ['books'],
    queryFn: api.listBooks
  });

  const jobsQuery = useQuery({
    queryKey: ['preprocess-jobs'],
    queryFn: () => api.listPreprocessJobs(),
    // Automatic polling fallback in case a reverse proxy buffers or drops SSE
    refetchInterval: (query) => {
      const list = query.state.data?.jobs ?? [];
      return list.some((j) => j.status === 'running' || j.status === 'queued') ? 3000 : false;
    }
  });

  const hasActivePreprocessJobs = useMemo(
    () => (jobsQuery.data?.jobs ?? []).some((j) => j.status === 'running' || j.status === 'queued'),
    [jobsQuery.data]
  );

  const prevHadActiveJobsRef = useRef(false);
  useEffect(() => {
    if (prevHadActiveJobsRef.current && !hasActivePreprocessJobs) {
      queryClient.invalidateQueries({ queryKey: ['books'] });
    }
    prevHadActiveJobsRef.current = hasActivePreprocessJobs;
  }, [hasActivePreprocessJobs, queryClient]);

  const seedMutation = useMutation({
    mutationFn: api.seedSampleBook,
    onMutate: () => setActionError(null),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['books'] });
      navigate(`/read/${res.book.id}/0`);
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '载入示例文章失败');
    }
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, title, author }: { id: string; title: string; author: string }) =>
      api.updateBook(id, { title, author }),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['books'] });
      setEditingBook(null);
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '更新书籍信息失败');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: api.deleteBook,
    onMutate: () => setActionError(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['books'] });
      queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] });
      setDeletingBookId(null);
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '删除书籍失败');
    }
  });

  const startJobMutation = useMutation({
    mutationFn: api.startPreprocessJob,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
      setPreprocessTarget(null);
    }
  });

  const pauseJobMutation = useMutation({
    mutationFn: api.pausePreprocessJob,
    onMutate: () => setActionError(null),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] }),
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '暂停任务失败');
    }
  });

  const resumeJobMutation = useMutation({
    mutationFn: api.resumePreprocessJob,
    onMutate: () => setActionError(null),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] }),
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '恢复任务失败');
    }
  });

  const retryJobMutation = useMutation({
    mutationFn: api.retryPreprocessJob,
    onMutate: () => setActionError(null),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] }),
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '重试任务失败');
    }
  });

  const cancelJobMutation = useMutation({
    mutationFn: api.cancelPreprocessJob,
    onMutate: () => setActionError(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['preprocess-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['books'] });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '取消任务失败');
    }
  });

  const books = booksQuery.data?.books ?? [];
  const jobs = jobsQuery.data?.jobs ?? [];

  const latestJobByBook = useMemo(() => {
    const map = new Map<string, PreprocessJobSummary>();
    for (const job of jobs) {
      if (!map.has(job.bookId)) {
        map.set(job.bookId, job);
      }
    }
    return map;
  }, [jobs]);

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return books;
    return books.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.description.toLowerCase().includes(q)
    );
  }, [books, searchQuery]);

  const openEdit = (book: BookSummary) => {
    updateMutation.reset();
    setEditingBook(book);
    setEditTitle(book.title);
    setEditAuthor(book.author);
  };

  useOverlayLayer(
    Boolean(preprocessTarget),
    () => {
      startJobMutation.reset();
      setPreprocessTarget(null);
    },
    { lockScroll: true }
  );
  useOverlayLayer(Boolean(editingBook), () => setEditingBook(null), { lockScroll: true });

  return (
    <div className="space-y-6 pb-12">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">我的英语书架</h1>
          <p className="text-sm text-secondary">
            {books.length > 0
              ? `共收藏 ${books.length} 本书籍/文章，支持后台 AI 意群与词组预处理以实现阅读秒开。`
              : '导入 EPUB、TXT、Markdown 或直接粘贴英文文章，开启意群直读之旅。'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={seedMutation.isPending}
            onClick={() => seedMutation.mutate()}
            className="btn-secondary"
          >
            {seedMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            <span>载入示例文章</span>
          </button>

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="btn-primary"
          >
            <Plus className="w-4 h-4" />
            <span>导入书籍 / 文章</span>
          </button>
        </div>
      </header>

      {actionError && (
        <div className="rounded-xl px-4 py-2.5 border border-red-500/30 bg-red-500/10 text-red-600 text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="break-words">{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="关闭错误提示"
            className="p-1 rounded hover:bg-black/10 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {books.length > 0 && (
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索书名、作者或简介..."
            className="input-editorial"
            style={{ paddingLeft: '2.4rem' }}
          />
        </div>
      )}

      {booksQuery.isLoading ? (
        <div className="flex items-center gap-2.5 text-secondary py-12">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>正在加载书架...</span>
        </div>
      ) : books.length === 0 ? (
        <div className="surface-card rounded-2xl p-8 sm:p-12 text-center space-y-5">
          <div
            className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <BookOpen className="w-7 h-7" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-lg font-bold">书架还是空的</h2>
            <p className="text-sm text-secondary leading-relaxed">
              你可以上传本地 <strong>EPUB / TXT / Markdown</strong> 英文书，直接粘贴外刊文章，或一键导入内置的
              <strong>意群阅读双章示例文章</strong>立即体验。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="btn-primary"
            >
              <Plus className="w-4 h-4" />
              <span>导入第一本书</span>
            </button>
            <button
              type="button"
              disabled={seedMutation.isPending}
              onClick={() => seedMutation.mutate()}
              className="btn-secondary"
            >
              {seedMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>一键体验示例文章</span>
            </button>
          </div>
        </div>
      ) : filteredBooks.length === 0 ? (
        <div className="surface-card rounded-2xl p-8 text-center text-sm text-secondary">
          未找到与 “{searchQuery}” 匹配的书籍。
        </div>
      ) : (
        <div className="grid lg:grid-cols-2 gap-5">
          {filteredBooks.map((book) => {
            const sourceMeta = SOURCE_LABELS[book.sourceType];
            const isOutlineOnly = book.totalChapters === 0;
            const targetPath = isOutlineOnly
              ? '/studio'
              : `/read/${book.id}/${book.lastChapterIndex}`;
            const progressPct =
              book.totalChapters > 0
                ? Math.round(((book.lastChapterIndex + 1) / book.totalChapters) * 100)
                : 0;
            const isDeleting = deletingBookId === book.id;
            const job = latestJobByBook.get(book.id);
            const showJobPanel =
              job && (job.status === 'running' || job.status === 'queued' || job.status === 'paused' || job.status === 'failed');

            return (
              <article
                key={book.id}
                className="surface-card rounded-2xl overflow-hidden flex flex-col justify-between transition-colors duration-150 hover:border-teal-700/40"
              >
                <div
                  onClick={() => navigate(targetPath)}
                  className="p-5 flex gap-4 cursor-pointer flex-1"
                >
                  {book.coverUrl ? (
                    <img
                      src={book.coverUrl}
                      alt={book.title}
                      className="w-24 h-32 rounded-xl object-cover shrink-0 border"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    />
                  ) : (
                    <div
                      className="w-24 h-32 rounded-xl shrink-0 p-2 flex flex-col justify-between border relative overflow-hidden"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-strong)'
                      }}
                    >
                      <span
                        className="absolute left-0 top-0 bottom-0 w-1.5"
                        style={{ backgroundColor: sourceMeta.tone }}
                      />
                      <span
                        className="text-[9px] font-bold uppercase tracking-wider pl-1 truncate"
                        style={{ color: sourceMeta.tone }}
                      >
                        {sourceMeta.label}
                      </span>
                      <div
                        lang="en"
                        className="font-reading-serif text-[11px] font-semibold leading-snug line-clamp-4 pl-1 break-words"
                      >
                        {book.title}
                      </div>
                    </div>
                  )}

                  <div className="min-w-0 flex-1 flex flex-col justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap mb-1">
                        <span
                          className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                          style={{
                            backgroundColor: 'var(--accent-soft)',
                            color: 'var(--accent-primary)'
                          }}
                        >
                          {book.coverUrl ? sourceMeta.label : ORIGIN_LABELS[book.sourceType]}
                        </span>
                        {isOutlineOnly && (
                          <span className="text-[10px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap text-[color:var(--tone-warn)] bg-amber-500/15">
                            已定大纲
                          </span>
                        )}
                        {!isOutlineOnly && book.preprocessStatus === 'done' && (
                          <span
                            className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap"
                            style={{
                              backgroundColor: 'var(--accent-soft)',
                              color: 'var(--accent-primary)'
                            }}
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>已预处理</span>
                          </span>
                        )}
                        {!isOutlineOnly && book.preprocessStatus === 'partial' && !showJobPanel && (
                          <span
                            className="text-[10px] px-2 py-0.5 rounded-full whitespace-nowrap text-[color:var(--tone-warn)] bg-amber-500/15"
                          >
                            部分预处理
                          </span>
                        )}
                      </div>
                      <h3 className="font-bold text-base leading-snug line-clamp-2">
                        {book.title}
                      </h3>
                      {book.author && (
                        <p className="text-xs text-muted mt-0.5 truncate">{book.author}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-3 text-[11px] text-muted pt-1 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">
                        <Layers className="w-3 h-3" />
                        {book.totalChapters} 章
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <FileText className="w-3 h-3" />
                        {formatWordCount(book.wordCount)}
                      </span>
                    </div>
                  </div>
                </div>

                {showJobPanel && job && (
                  <div
                    className="px-4 py-2.5 border-t space-y-1.5 text-xs"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundColor:
                        job.status === 'failed' ? 'rgba(239,68,68,0.06)' : 'var(--accent-soft)'
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-medium min-w-0">
                        {(job.status === 'running' || job.status === 'queued') && (
                          <Loader2
                            className="w-3.5 h-3.5 animate-spin shrink-0"
                            style={{ color: 'var(--accent-primary)' }}
                          />
                        )}
                        {job.status === 'paused' && (
                          <Pause className="w-3.5 h-3.5 shrink-0 text-[color:var(--tone-warn)]" />
                        )}
                        {job.status === 'failed' && (
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 text-red-600" />
                        )}
                        <span className="truncate">
                          {job.status === 'running'
                            ? `AI 预处理中 ${job.processedUnits}/${job.totalUnits} 句 (${job.progressPct}%)`
                            : job.status === 'queued'
                              ? '预处理队列等待中...'
                              : job.status === 'paused'
                                ? `已暂停 ${job.processedUnits}/${job.totalUnits} 句`
                                : '预处理出错'}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {(job.status === 'running' || job.status === 'queued') && (
                          <button
                            type="button"
                            title="暂停任务"
                            aria-label="暂停任务"
                            onClick={() => pauseJobMutation.mutate(job.id)}
                            className="min-w-8 min-h-8 inline-flex items-center justify-center p-1 rounded hover:bg-black/10 cursor-pointer"
                          >
                            <Pause className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {job.status === 'paused' && (
                          <button
                            type="button"
                            title="继续任务"
                            aria-label="继续任务"
                            onClick={() => resumeJobMutation.mutate(job.id)}
                            className="min-w-8 min-h-8 inline-flex items-center justify-center p-1 rounded hover:bg-black/10 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {job.status === 'failed' && (
                          <button
                            type="button"
                            title="重试任务"
                            aria-label="重试任务"
                            onClick={() => retryJobMutation.mutate(job.id)}
                            className="min-w-8 min-h-8 inline-flex items-center justify-center p-1 rounded hover:bg-black/10 cursor-pointer text-red-700"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          title="取消任务"
                          aria-label="取消任务"
                          onClick={() => cancelJobMutation.mutate(job.id)}
                          className="min-w-8 min-h-8 inline-flex items-center justify-center p-1 rounded hover:bg-black/10 cursor-pointer text-muted"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {job.status !== 'failed' && (
                      <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--hover-overlay)' }}>
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${job.progressPct}%`,
                            backgroundColor: 'var(--accent-primary)'
                          }}
                        />
                      </div>
                    )}

                    {job.errorMessage && (
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <p className="text-[11px] text-red-600 line-clamp-2 m-0 flex-1">
                          {job.errorMessage}
                        </p>
                        {job.status === 'failed' && (
                          <button
                            type="button"
                            onClick={() => navigate(`/read/${book.id}/${book.lastChapterIndex}?webAi=1`)}
                            className="text-[11px] font-semibold underline cursor-pointer shrink-0"
                            style={{ color: 'var(--accent-primary)' }}
                          >
                            改用网页 AI 免 Key →
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div
                  className="px-5 py-3 border-t space-y-2.5"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-muted">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {isOutlineOnly
                          ? '总控大纲已保存 · 待写第 1 章'
                          : book.lastReadAt
                            ? `读至第 ${book.lastChapterIndex + 1} / ${book.totalChapters} 章`
                            : '尚未开始阅读'}
                      </span>
                      <span>{!isOutlineOnly && book.lastReadAt ? `${progressPct}%` : '0%'}</span>
                    </div>
                    <div
                      className="h-1.5 rounded-full overflow-hidden"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${!isOutlineOnly && book.lastReadAt ? progressPct : 0}%`,
                          backgroundColor: 'var(--accent-primary)'
                        }}
                      />
                    </div>
                  </div>

                  {isDeleting ? (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-xs text-red-600 font-medium">确认删除本书？</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setDeletingBookId(null)}
                          className="min-w-8 min-h-8 inline-flex items-center justify-center p-1.5 rounded-lg text-muted hover:bg-black/5 cursor-pointer"
                          aria-label="取消删除"
                        >
                          <X className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          disabled={deleteMutation.isPending}
                          onClick={() => deleteMutation.mutate(book.id)}
                          aria-label="确认删除书籍"
                          className="min-h-8 px-3 py-1 rounded-lg text-xs font-semibold bg-red-600 text-white hover:bg-red-700 cursor-pointer"
                        >
                          {deleteMutation.isPending ? '删除中...' : '确认'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => navigate(targetPath)}
                        className="text-xs font-semibold cursor-pointer hover:underline whitespace-nowrap"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        {isOutlineOnly
                          ? '去工坊写第 1 章 →'
                          : book.lastReadAt
                            ? '继续阅读 →'
                            : '开始阅读 →'}
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        {!showJobPanel && !isOutlineOnly && (
                          <button
                            type="button"
                            onClick={() => {
                              startJobMutation.reset();
                              setPreprocessTarget(book);
                              setPpMode('standard');
                              setPpScope('all');
                            }}
                            title="启动 AI 意群与词组预处理"
                            aria-label={book.preprocessStatus === 'done' ? `升级 ${book.title} 的分析` : `预处理 ${book.title}`}
                            className="min-h-8 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap text-secondary hover:text-primary hover:bg-black/5 cursor-pointer transition-colors"
                          >
                            <Zap className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />
                            <span>{book.preprocessStatus === 'done' ? '升级分析' : 'AI 预处理'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEdit(book)}
                          title="编辑书名与作者"
                          aria-label={`编辑 ${book.title} 的书名与作者`}
                          className="min-w-8 min-h-8 inline-flex items-center justify-center p-1.5 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingBookId(book.id)}
                          title="删除书籍"
                          aria-label={`删除 ${book.title}`}
                          className="min-w-8 min-h-8 inline-flex items-center justify-center p-1.5 rounded-lg text-muted hover:text-red-600 hover:bg-red-500/10 cursor-pointer transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ImportBookModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(book) => {
          setImportOpen(false);
          navigate(`/read/${book.id}/0`);
        }}
      />

      {preprocessTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45"
          onClick={() => {
            startJobMutation.reset();
            setPreprocessTarget(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="启动后台 AI 意群预处理"
            className="surface-card rounded-2xl p-5 sm:p-6 max-w-md w-full max-h-[90dvh] overflow-y-auto space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-base font-bold">启动后台 AI 意群预处理</h3>
                <p className="text-xs text-muted mt-0.5 line-clamp-1">{preprocessTarget.title}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  startJobMutation.reset();
                  setPreprocessTarget(null);
                }}
                aria-label="关闭预处理弹窗"
                className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-secondary">预处理粒度</div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'light', label: '轻量', desc: '意群 + 词组' },
                    { id: 'standard', label: '标准', desc: '含完整句译' },
                    { id: 'deep', label: '深度', desc: '含语法主干' }
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPpMode(m.id)}
                    className="rounded-xl p-2.5 text-left border cursor-pointer"
                    style={{
                      borderColor: ppMode === m.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor: ppMode === m.id ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                    }}
                  >
                    <div className="text-xs font-semibold">{m.label}</div>
                    <div className="text-[11px] text-muted mt-0.5">{m.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-secondary">章节范围</div>
              <div className="flex items-center gap-4 text-xs">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={ppScope === 'all'}
                    onChange={() => setPpScope('all')}
                    className="accent-teal-700 cursor-pointer"
                  />
                  <span>全书（共 {preprocessTarget.totalChapters} 章）</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    checked={ppScope === 'first_n'}
                    onChange={() => setPpScope('first_n')}
                    className="accent-teal-700 cursor-pointer"
                  />
                  <span>前</span>
                  <input
                    type="number"
                    min={1}
                    max={preprocessTarget.totalChapters}
                    value={ppFirstN}
                    onChange={(e) => setPpFirstN(Math.max(1, Number(e.target.value) || 1))}
                    onFocus={() => setPpScope('first_n')}
                    className="w-12 px-1.5 py-0.5 rounded border text-center"
                    style={{ borderColor: 'var(--border-strong)' }}
                  />
                  <span>章</span>
                </label>
              </div>
            </div>

            {startJobMutation.error && (
              <div className="rounded-xl px-3 py-2.5 border border-red-500/30 bg-red-500/10 text-red-600 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-snug break-words">
                  {startJobMutation.error instanceof Error
                    ? startJobMutation.error.message
                    : '启动后台预处理失败'}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                const targetBook = preprocessTarget;
                startJobMutation.reset();
                setPreprocessTarget(null);
                navigate(`/read/${targetBook.id}/${targetBook.lastChapterIndex}?webAi=1`);
              }}
              className="w-full rounded-xl px-3.5 py-2.5 border text-left text-xs font-semibold cursor-pointer transition-colors flex items-center justify-between gap-2"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-primary)',
                color: 'var(--accent-primary)'
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>没有 API 额度？用网页端 AI 免 Key 复制回填 →</span>
              </span>
            </button>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  startJobMutation.reset();
                  setPreprocessTarget(null);
                }}
                className="btn-secondary"
              >
                取消
              </button>
              <button
                type="button"
                disabled={startJobMutation.isPending}
                onClick={() =>
                  startJobMutation.mutate({
                    bookId: preprocessTarget.id,
                    mode: ppMode,
                    scope: ppScope,
                    firstN: ppFirstN
                  })
                }
                className="btn-primary"
              >
                {startJobMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Zap className="w-4 h-4" />
                )}
                <span>开始后台预处理</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {editingBook && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45"
          onClick={() => setEditingBook(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="编辑书籍信息"
            className="surface-card rounded-2xl p-5 sm:p-6 max-w-md w-full max-h-[90dvh] overflow-y-auto space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold">编辑书籍信息</h3>
              <button
                type="button"
                onClick={() => setEditingBook(null)}
                aria-label="关闭编辑窗口"
                className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="edit-book-title" className="text-xs text-secondary block">
                  书名 / 标题
                </label>
                <input
                  id="edit-book-title"
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="edit-book-author" className="text-xs text-secondary block">
                  作者
                </label>
                <input
                  id="edit-book-author"
                  type="text"
                  value={editAuthor}
                  onChange={(e) => setEditAuthor(e.target.value)}
                  className="input-editorial"
                />
              </div>
            </div>
            {updateMutation.error && (
              <div className="rounded-xl px-3 py-2 border border-red-500/30 bg-red-500/10 text-red-600 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="break-words">
                  {updateMutation.error instanceof Error
                    ? updateMutation.error.message
                    : '更新书籍信息失败'}
                </span>
              </div>
            )}
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setEditingBook(null)}
                className="btn-secondary"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!editTitle.trim() || updateMutation.isPending}
                onClick={() =>
                  updateMutation.mutate({
                    id: editingBook.id,
                    title: editTitle.trim(),
                    author: editAuthor.trim()
                  })
                }
                className="btn-primary"
              >
                <Check className="w-4 h-4" />
                <span>保存修改</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
