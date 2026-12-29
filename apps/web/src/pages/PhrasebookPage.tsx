import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { VocabItemKind, VocabItemRecord } from '@readbook/shared';
import {
  BookmarkCheck,
  Search,
  Volume2,
  Trash2,
  Pencil,
  Check,
  X,
  RotateCw,
  BookOpen,
  Plus,
  Loader2,
  Sparkles,
  Clock,
  AlertCircle
} from 'lucide-react';
import { api } from '../lib/api';
import { useTtsPlayer } from '../lib/tts';
import { WordRootsPanel } from '../components/WordRootsPanel';
import { useOverlayLayer } from '../hooks/useOverlayLayer';

const KIND_LABELS: Record<VocabItemKind, { label: string; badgeBg: string; badgeText: string }> = {
  phrase: {
    label: '词组',
    badgeBg: 'var(--phrase-bg)',
    badgeText: 'var(--phrase-border)'
  },
  chunk: {
    label: '意群',
    badgeBg: 'var(--accent-soft)',
    badgeText: 'var(--accent-primary)'
  },
  word: {
    label: '单词',
    badgeBg: 'var(--bg-subtle)',
    badgeText: 'var(--text-secondary)'
  }
};

function formatNextReview(isoSql: string): { label: string; isDue: boolean } {
  const parsed = new Date(isoSql.includes('T') ? isoSql : isoSql.replace(' ', 'T') + 'Z');
  const diffMs = parsed.getTime() - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return { label: '待复习', isDue: true };
  }
  const diffHours = Math.round(diffMs / (1000 * 60 * 60));
  if (diffHours < 24) {
    return { label: `${Math.max(1, diffHours)} 小时后复习`, isDue: false };
  }
  const diffDays = Math.round(diffHours / 24);
  return { label: `${diffDays} 天后复习`, isDue: false };
}

function highlightInContext(sentence: string, phrase: string) {
  const normalized = sentence.replace(/\s+([.,!?;:])/g, '$1');
  if (!normalized || !phrase) return normalized;
  const idx = normalized.toLowerCase().indexOf(phrase.toLowerCase());
  if (idx < 0) return normalized;
  return (
    <>
      {normalized.slice(0, idx)}
      <mark
        className="rounded px-1 py-0.5 font-semibold"
        style={{ backgroundColor: 'var(--phrase-bg)', color: 'var(--text-primary)' }}
      >
        {normalized.slice(idx, idx + phrase.length)}
      </mark>
      {normalized.slice(idx + phrase.length)}
    </>
  );
}

export function PhrasebookPage() {
  const queryClient = useQueryClient();

  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<VocabItemKind | ''>('');
  const [bookFilter, setBookFilter] = useState('');
  const [dueOnly, setDueOnly] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [addText, setAddText] = useState('');
  const [addKind, setAddKind] = useState<VocabItemKind>('phrase');
  const [addMeaning, setAddMeaning] = useState('');
  const [addNote, setAddNote] = useState('');
  const [addContext, setAddContext] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editMeaning, setEditMeaning] = useState('');
  const [editNote, setEditNote] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [reviewQueue, setReviewQueue] = useState<VocabItemRecord[] | null>(null);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const reviewSessionRef = useRef(0);

  const booksQuery = useQuery({
    queryKey: ['books'],
    queryFn: api.listBooks
  });

  const vocabQuery = useQuery({
    queryKey: ['vocab', searchQuery, kindFilter, bookFilter, dueOnly],
    queryFn: () =>
      api.listVocab({
        q: searchQuery,
        kind: kindFilter,
        bookId: bookFilter || undefined,
        dueOnly
      })
  });

  const createMutation = useMutation({
    mutationFn: api.createVocabItem,
    onMutate: () => setActionError(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vocab'] });
      setAddOpen(false);
      setAddText('');
      setAddMeaning('');
      setAddNote('');
      setAddContext('');
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '添加词组失败');
    }
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, meaning, note }: { id: string; meaning: string; note: string }) =>
      api.updateVocabItem(id, { meaning, note }),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vocab'] });
      setEditingId(null);
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '更新词组失败');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: api.deleteVocabItem,
    onMutate: () => setActionError(null),
    onSuccess: () => {
      setConfirmDeleteId(null);
      queryClient.invalidateQueries({ queryKey: ['vocab'] });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : '删除词组失败');
    }
  });

  const reviewMutation = useMutation({
    mutationFn: ({
      id,
      quality
    }: {
      id: string;
      quality: 1 | 2 | 3 | 4;
      sessionId: number;
    }) => api.reviewVocabItem(id, quality),
    onMutate: () => setActionError(null),
    onSuccess: (_res, { sessionId }) => {
      queryClient.invalidateQueries({ queryKey: ['vocab'] });
      if (sessionId !== reviewSessionRef.current) return;
      setReviewedCount((c) => c + 1);
      setRevealed(false);
      setReviewIndex((i) => i + 1);
    },
    onError: (err, { sessionId }) => {
      if (sessionId !== reviewSessionRef.current) return;
      setActionError(err instanceof Error ? err.message : '提交复习记录失败');
    }
  });

  const tts = useTtsPlayer();

  useEffect(() => {
    return () => {
      tts.stop();
    };
  }, [tts.stop]);

  const speak = (text: string) => {
    tts.speak(text, { toggle: true });
  };

  const items = vocabQuery.data?.items ?? [];
  const stats = vocabQuery.data?.stats ?? {
    total: 0,
    dueCount: 0,
    masteredCount: 0,
    phraseCount: 0,
    chunkCount: 0,
    wordCount: 0
  };

  const dueItems = useMemo(
    () => items.filter((item) => formatNextReview(item.nextReviewAt).isDue),
    [items]
  );

  const startReview = () => {
    const queue = dueItems.length > 0 ? dueItems : items.slice(0, 15);
    if (queue.length === 0) return;
    reviewSessionRef.current += 1;
    reviewMutation.reset();
    setActionError(null);
    setReviewQueue(queue);
    setReviewIndex(0);
    setRevealed(false);
    setReviewedCount(0);
  };

  const closeReview = () => {
    reviewSessionRef.current += 1;
    reviewMutation.reset();
    setReviewQueue(null);
  };

  useOverlayLayer(addOpen, () => setAddOpen(false), { lockScroll: true });
  useOverlayLayer(Boolean(reviewQueue), closeReview, { lockScroll: true });

  const currentReviewItem =
    reviewQueue && reviewIndex < reviewQueue.length ? reviewQueue[reviewIndex] : null;

  return (
    <div className="space-y-6 pb-12">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">词组与意群收藏本</h1>
          <p className="text-sm text-secondary">
            以完整词组（如 meeting group）和地道意群为单位记忆，配合 SM-2 间隔重复算法高效复习。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              createMutation.reset();
              setAddOpen(true);
            }}
            className="btn-secondary"
          >
            <Plus className="w-4 h-4" />
            <span>手动添加</span>
          </button>

          <button
            type="button"
            disabled={items.length === 0}
            onClick={startReview}
            className="btn-primary whitespace-nowrap"
          >
            <RotateCw className="w-4 h-4 shrink-0" />
            <span className="whitespace-nowrap">
              {stats.dueCount > 0 ? `复习待回顾 (${stats.dueCount})` : '自由闪卡复习'}
            </span>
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

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="surface-card rounded-2xl p-4">
          <div className="text-xs text-muted">总收藏表达</div>
          <div className="text-2xl font-bold mt-1">{stats.total}</div>
        </div>
        <div className="surface-card rounded-2xl p-4">
          <div className="text-xs text-muted">今日待复习 (SM-2)</div>
          <div
            className="text-2xl font-bold mt-1"
            style={{ color: stats.dueCount > 0 ? 'var(--phrase-border)' : 'var(--accent-primary)' }}
          >
            {stats.dueCount}
          </div>
        </div>
        <div className="surface-card rounded-2xl p-4">
          <div className="text-xs text-muted">词组 / 意群</div>
          <div className="text-2xl font-bold mt-1">
            {stats.phraseCount} <span className="text-sm font-normal text-muted">/ {stats.chunkCount}</span>
          </div>
        </div>
        <div className="surface-card rounded-2xl p-4">
          <div className="text-xs text-muted">已熟练掌握 (4-5级)</div>
          <div className="text-2xl font-bold mt-1" style={{ color: 'var(--accent-primary)' }}>
            {stats.masteredCount}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索词组、中文释义或原句..."
            className="input-editorial"
            style={{ paddingLeft: '2.4rem' }}
          />
        </div>

        <div
          className="inline-flex p-1 rounded-xl border text-xs font-medium"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
        >
          {(
            [
              { id: '', label: '全部' },
              { id: 'phrase', label: '词组' },
              { id: 'chunk', label: '意群' },
              { id: 'word', label: '单词' }
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setKindFilter(tab.id)}
              className="px-3 py-1.5 rounded-lg cursor-pointer transition-colors"
              style={
                kindFilter === tab.id
                  ? {
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--accent-primary)',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                    }
                  : { color: 'var(--text-secondary)' }
              }
            >
              {tab.label}
            </button>
          ))}
        </div>

        {booksQuery.data && booksQuery.data.books.length > 0 && (
          <select
            value={bookFilter}
            onChange={(e) => setBookFilter(e.target.value)}
            className="input-editorial w-auto max-w-[200px] py-2 text-xs cursor-pointer"
          >
            <option value="">全部来源书籍</option>
            {booksQuery.data.books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
        )}

        <label className="inline-flex items-center gap-1.5 text-xs text-secondary cursor-pointer select-none">
          <input
            type="checkbox"
            checked={dueOnly}
            onChange={(e) => setDueOnly(e.target.checked)}
            className="accent-teal-700 w-4 h-4 cursor-pointer"
          />
          <span>仅看待复习</span>
        </label>
      </div>

      {vocabQuery.isLoading ? (
        <div className="flex items-center gap-2 text-secondary py-12">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>正在加载词组本...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="surface-card rounded-2xl p-10 text-center space-y-4">
          <div
            className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <BookmarkCheck className="w-6 h-6" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h2 className="text-base font-bold">
              {stats.total === 0 ? '还没有收藏任何词组或意群' : '当前筛选条件下没有结果'}
            </h2>
            <p className="text-xs text-secondary leading-relaxed">
              在阅读器中点击任意词组（如 <strong>meeting group</strong>）或打开整句解析抽屉，点击「收藏整个词组 / 收藏意群」即可沉淀到这里。
            </p>
          </div>
          <Link to="/" className="btn-primary no-underline inline-flex">
            <BookOpen className="w-4 h-4" />
            <span>前往书架阅读收藏</span>
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const meta = KIND_LABELS[item.kind];
            const reviewMeta = formatNextReview(item.nextReviewAt);
            const isEditing = editingId === item.id;

            return (
              <article
                key={item.id}
                className="surface-card rounded-2xl p-5 space-y-3 transition-colors"
              >
                <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-reading-serif text-lg font-bold m-0">{item.text}</h3>
                      <span
                        className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                        style={{ backgroundColor: meta.badgeBg, color: meta.badgeText }}
                      >
                        {meta.label}
                      </span>
                      <span
                        className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full"
                        style={{
                          backgroundColor: reviewMeta.isDue
                            ? 'rgba(217, 119, 6, 0.14)'
                            : 'var(--bg-subtle)',
                          color: reviewMeta.isDue ? 'var(--tone-warn)' : 'var(--text-muted)'
                        }}
                      >
                        <Clock className="w-2.5 h-2.5" />
                        {reviewMeta.label}
                      </span>
                    </div>

                    {isEditing ? (
                      <div className="space-y-2 pt-2 max-w-xl">
                        <input
                          type="text"
                          value={editMeaning}
                          onChange={(e) => setEditMeaning(e.target.value)}
                          placeholder="中文释义"
                          className="input-editorial py-1.5 text-sm"
                        />
                        <input
                          type="text"
                          value={editNote}
                          onChange={(e) => setEditNote(e.target.value)}
                          placeholder="用法笔记（选填）"
                          className="input-editorial py-1.5 text-xs"
                        />
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={!editMeaning.trim() || updateMutation.isPending}
                            onClick={() =>
                              updateMutation.mutate({
                                id: item.id,
                                meaning: editMeaning.trim(),
                                note: editNote.trim()
                              })
                            }
                            className="btn-primary py-1 px-3 text-xs"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>保存</span>
                          </button>
                        <button
                          type="button"
                          onClick={() => {
                            updateMutation.reset();
                            setEditingId(null);
                          }}
                          className="btn-secondary py-1 px-2.5 text-xs"
                        >
                          取消
                        </button>
                        </div>
                        {updateMutation.error && (
                          <div className="text-xs text-red-600 flex items-center gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {updateMutation.error instanceof Error
                                ? updateMutation.error.message
                                : '更新词组失败'}
                            </span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="text-sm font-medium text-primary">{item.meaning}</div>
                        {item.note && <div className="text-xs text-secondary">{item.note}</div>}
                      </>
                    )}
                  </div>

                  <div className="flex flex-col items-end gap-2 shrink-0">
                    <div className="flex items-center gap-1 flex-wrap justify-end">
                      <button
                        type="button"
                        onClick={() => speak(item.text)}
                        title="朗读"
                        aria-label={`朗读 ${item.text}`}
                        className="min-w-8 min-h-8 inline-flex items-center justify-center p-1.5 rounded-lg text-secondary hover:text-primary hover:bg-black/5 cursor-pointer"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          updateMutation.reset();
                          setConfirmDeleteId(null);
                          setEditingId(item.id);
                          setEditMeaning(item.meaning);
                          setEditNote(item.note);
                        }}
                        title="编辑释义与笔记"
                        aria-label={`编辑 ${item.text} 的释义与笔记`}
                        className="min-w-8 min-h-8 inline-flex items-center justify-center p-1.5 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      {confirmDeleteId === item.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deleteMutation.isPending}
                            onClick={() => deleteMutation.mutate(item.id)}
                            className="min-h-8 px-2 py-1 rounded-lg text-xs font-semibold hover:bg-red-500/10 cursor-pointer whitespace-nowrap disabled:opacity-50"
                            style={{ color: 'var(--tone-danger)' }}
                          >
                            {deleteMutation.isPending ? '删除中...' : '确认删除'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-8 px-2 py-1 rounded-lg text-xs text-muted hover:text-primary hover:bg-black/5 cursor-pointer whitespace-nowrap"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(item.id)}
                          title="删除"
                          aria-label={`删除 ${item.text}`}
                          className="min-w-8 min-h-8 inline-flex items-center justify-center p-1.5 rounded-lg text-muted hover:text-red-600 hover:bg-red-500/10 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1" title={`掌握度 ${item.masteryLevel}/5`}>
                      {[1, 2, 3, 4, 5].map((lv) => (
                        <span
                          key={lv}
                          className="w-2 h-2 rounded-full"
                          style={{
                            backgroundColor:
                              lv <= item.masteryLevel
                                ? 'var(--accent-primary)'
                                : 'var(--border-strong)'
                          }}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {item.kind === 'word' &&
                  item.wordRoots &&
                  (item.wordRoots.morphemes.length > 0 || Boolean(item.wordRoots.etymology)) && (
                    <WordRootsPanel
                      word={item.lemma || item.text}
                      wordRoots={item.wordRoots}
                      compact
                    />
                  )}

                {(item.contextSentence || item.bookTitle) && (
                  <div
                    className="rounded-xl px-3.5 py-2.5 text-xs space-y-1.5"
                    style={{ backgroundColor: 'var(--bg-canvas)' }}
                  >
                    {item.contextSentence && (
                      <p className="font-reading-serif text-sm text-secondary leading-relaxed m-0">
                        {highlightInContext(item.contextSentence, item.text)}
                      </p>
                    )}
                    {item.bookId && item.bookTitle && (
                      <div className="flex items-center justify-between text-[11px] text-muted">
                        <span className="truncate">
                          出自：《{item.bookTitle}》
                          {item.chapterTitle ? ` · ${item.chapterTitle}` : ''}
                        </span>
                        <Link
                          to={`/read/${item.bookId}/${item.chapterIndex ?? 0}`}
                          className="font-semibold no-underline hover:underline shrink-0 ml-2"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          回到原文 →
                        </Link>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {addOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45"
          onClick={() => setAddOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="手动收藏词组或意群"
            className="surface-card rounded-2xl p-5 sm:p-6 max-w-md w-full max-h-[90dvh] overflow-y-auto space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold">手动收藏词组 / 意群</h3>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                aria-label="关闭弹窗"
                className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-secondary">类型</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'phrase', label: '词组' },
                      { id: 'chunk', label: '意群' },
                      { id: 'word', label: '单词' }
                    ] as const
                  ).map((k) => (
                    <button
                      key={k.id}
                      type="button"
                      onClick={() => setAddKind(k.id)}
                      className="py-1.5 rounded-lg text-xs font-medium border cursor-pointer"
                      style={{
                        borderColor:
                          addKind === k.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                        backgroundColor:
                          addKind === k.id ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                      }}
                    >
                      {k.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="add-vocab-text" className="block text-xs font-medium text-secondary">
                  英文表达
                </label>
                <input
                  id="add-vocab-text"
                  type="text"
                  value={addText}
                  onChange={(e) => setAddText(e.target.value)}
                  placeholder="例如：meeting group / in light of"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="add-vocab-meaning" className="block text-xs font-medium text-secondary">
                  中文语境释义
                </label>
                <input
                  id="add-vocab-meaning"
                  type="text"
                  value={addMeaning}
                  onChange={(e) => setAddMeaning(e.target.value)}
                  placeholder="填写当前语境下的中文释义"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="add-vocab-note" className="block text-xs font-medium text-secondary">
                  用法提示（选填）
                </label>
                <input
                  id="add-vocab-note"
                  type="text"
                  value={addNote}
                  onChange={(e) => setAddNote(e.target.value)}
                  placeholder="例如：常见搭配或语气说明"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="add-vocab-context" className="block text-xs font-medium text-secondary">
                  所在英文例句（选填）
                </label>
                <textarea
                  id="add-vocab-context"
                  rows={2}
                  value={addContext}
                  onChange={(e) => setAddContext(e.target.value)}
                  placeholder="粘贴包含该表达的原句"
                  className="input-editorial resize-none"
                />
              </div>
            </div>
            {createMutation.error && (
              <div className="rounded-xl px-3 py-2 border border-red-500/30 bg-red-500/10 text-red-600 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="break-words">
                  {createMutation.error instanceof Error
                    ? createMutation.error.message
                    : '添加词组失败'}
                </span>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="btn-secondary"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!addText.trim() || !addMeaning.trim() || createMutation.isPending}
                onClick={() =>
                  createMutation.mutate({
                    text: addText.trim(),
                    lemma: addText.trim().toLowerCase(),
                    kind: addKind,
                    meaning: addMeaning.trim(),
                    phonetic: '',
                    note: addNote.trim(),
                    contextSentence: addContext.trim(),
                    bookId: null,
                    chapterId: null
                  })
                }
                className="btn-primary"
              >
                <Check className="w-4 h-4" />
                <span>保存收藏</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {reviewQueue && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]"
          onClick={closeReview}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="SM-2 词组闪卡复习"
            className="surface-card rounded-2xl p-5 sm:p-8 max-w-lg w-full max-h-[90dvh] overflow-y-auto shadow-2xl space-y-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--accent-primary)' }}>
                <Sparkles className="w-4 h-4" />
                <span>SM-2 词组闪卡复习</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted">
                  {Math.min(reviewIndex + 1, reviewQueue.length)} / {reviewQueue.length}
                </span>
                <button
                  type="button"
                  onClick={closeReview}
                  aria-label="关闭复习窗口"
                  className="min-w-8 min-h-8 inline-flex items-center justify-center rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {currentReviewItem ? (
              <div className="space-y-5">
                <div
                  className="rounded-2xl p-6 text-center space-y-3 border"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)'
                  }}
                >
                  <span
                    className="inline-block text-[10px] font-semibold px-2.5 py-0.5 rounded-full"
                    style={{
                      backgroundColor: KIND_LABELS[currentReviewItem.kind].badgeBg,
                      color: KIND_LABELS[currentReviewItem.kind].badgeText
                    }}
                  >
                    {KIND_LABELS[currentReviewItem.kind].label}
                  </span>
                  <div className="font-reading-serif text-2xl sm:text-3xl font-bold">
                    {currentReviewItem.text}
                  </div>
                  <button
                    type="button"
                    onClick={() => speak(currentReviewItem.text)}
                    className="btn-secondary py-1 px-3 text-xs mx-auto"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>听发音</span>
                  </button>
                  {currentReviewItem.contextSentence && (
                    <p className="font-reading-serif text-sm text-secondary leading-relaxed pt-2 m-0">
                      {highlightInContext(currentReviewItem.contextSentence, currentReviewItem.text)}
                    </p>
                  )}
                </div>

                {revealed ? (
                  <div className="space-y-4">
                    <div
                      className="rounded-xl p-4 text-center space-y-1"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    >
                      <div className="text-base font-bold">{currentReviewItem.meaning}</div>
                      {currentReviewItem.note && (
                        <div className="text-xs text-secondary">{currentReviewItem.note}</div>
                      )}
                    </div>

                    {currentReviewItem.kind === 'word' &&
                      currentReviewItem.wordRoots &&
                      (currentReviewItem.wordRoots.morphemes.length > 0 ||
                        Boolean(currentReviewItem.wordRoots.etymology)) && (
                        <WordRootsPanel
                          word={currentReviewItem.lemma || currentReviewItem.text}
                          wordRoots={currentReviewItem.wordRoots}
                          compact
                        />
                      )}

                    {reviewMutation.error && (
                      <div className="rounded-xl px-3 py-2 border border-red-500/30 bg-red-500/10 text-red-600 text-xs flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span className="break-words">
                          {reviewMutation.error instanceof Error
                            ? reviewMutation.error.message
                            : '提交复习记录失败'}
                        </span>
                      </div>
                    )}

                    <div className="grid grid-cols-4 gap-2">
                      {(
                        [
                          { q: 1, label: '忘记', sub: '6小时后', tone: 'var(--tone-danger)' },
                          { q: 2, label: '模糊', sub: '稍后巩固', tone: 'var(--tone-warn)' },
                          { q: 3, label: '记住', sub: '按期递增', tone: 'var(--tone-ok)' },
                          { q: 4, label: '秒懂', sub: '拉长间隔', tone: 'var(--tone-great)' }
                        ] as const
                      ).map((btn) => (
                        <button
                          key={btn.q}
                          type="button"
                          disabled={reviewMutation.isPending}
                          onClick={() =>
                            reviewMutation.mutate({
                              id: currentReviewItem.id,
                              quality: btn.q,
                              sessionId: reviewSessionRef.current
                            })
                          }
                          className="rounded-xl py-2.5 px-2 border text-center cursor-pointer hover:opacity-90 transition-opacity"
                          style={{
                            borderColor: btn.tone,
                            color: btn.tone,
                            backgroundColor: 'var(--bg-canvas)'
                          }}
                        >
                          <div className="text-xs font-bold">{btn.label}</div>
                          <div className="text-[10px] opacity-80 mt-0.5">{btn.sub}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setRevealed(true)}
                    className="btn-primary w-full py-2.5"
                  >
                    显示中文语境释义
                  </button>
                )}
              </div>
            ) : (
              <div className="text-center py-6 space-y-4">
                <div
                  className="w-12 h-12 rounded-full mx-auto flex items-center justify-center"
                  style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
                >
                  <Check className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <div className="text-lg font-bold">本轮复习完成！</div>
                  <div className="text-xs text-secondary">
                    共完成 {reviewedCount} 个词组/意群回顾，SM-2 下次复习时间已自动更新。
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeReview}
                  className="btn-primary"
                >
                  返回词组本
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
