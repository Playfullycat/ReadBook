import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  chunksToSplitIndices,
  joinTokens,
  splitIndicesToChunks,
  type ChunkCritiqueResponse,
  type SentenceRecord
} from '@readbook/shared';
import {
  Scissors,
  Check,
  Sparkles,
  RotateCcw,
  Eye,
  Loader2,
  AlertTriangle,
  X,
  Eraser
} from 'lucide-react';
import { api } from '../lib/api';

const CLOSING_TRAILING_PUNCT = /^[.,!?;:%)\]}”’»…—]+$/;
const OPENING_PUNCT = /^[(\[{“‘«]+$/;

function countQuoteBefore(tokens: string[], quote: string, endExclusive: number): number {
  let count = 0;
  for (let i = 0; i < endExclusive; i++) {
    if (tokens[i] === quote) count++;
  }
  return count;
}

export function isForbiddenSplitSlot(tokens: string[], splitAfter: number): boolean {
  if (splitAfter < 0 || splitAfter >= tokens.length - 1) return true;
  const current = tokens[splitAfter];
  const next = tokens[splitAfter + 1];

  if (CLOSING_TRAILING_PUNCT.test(next)) return true;
  if ((next === '"' || next === "'") && countQuoteBefore(tokens, next, splitAfter + 1) % 2 === 1) {
    return true;
  }

  if (OPENING_PUNCT.test(current)) return true;
  if ((current === '"' || current === "'") && countQuoteBefore(tokens, current, splitAfter) % 2 === 0) {
    return true;
  }

  return false;
}

export function filterValidSplits(tokens: string[], splits: number[]): number[] {
  return splits.filter((idx) => !isForbiddenSplitSlot(tokens, idx));
}

export interface GluedTokenUnit {
  text: string;
  endIndex: number;
  allowSplitAfter: boolean;
}

export function groupGluedTokens(tokens: string[]): GluedTokenUnit[] {
  const units: GluedTokenUnit[] = [];
  let start = 0;
  for (let i = 0; i < tokens.length; i++) {
    const isLast = i === tokens.length - 1;
    const allowSplitAfter = !isLast && !isForbiddenSplitSlot(tokens, i);
    if (isLast || allowSplitAfter) {
      units.push({
        text: joinTokens(tokens.slice(start, i + 1)),
        endIndex: i,
        allowSplitAfter
      });
      start = i + 1;
    }
  }
  return units;
}

interface ManualChunkEditorProps {
  sentence: SentenceRecord;
  onSaved: () => void;
  onClose: () => void;
}

export function ManualChunkEditor({ sentence, onSaved, onClose }: ManualChunkEditorProps) {
  const initialSplits = useMemo(() => {
    if (sentence.userChunks && sentence.userChunks.length > 0) {
      return filterValidSplits(sentence.tokens, chunksToSplitIndices(sentence.userChunks));
    }
    return [];
  }, [sentence.tokens, sentence.userChunks]);

  const [trackedSentenceId, setTrackedSentenceId] = useState(sentence.id);
  const [splits, setSplits] = useState<number[]>(initialSplits);
  const [showAiCompare, setShowAiCompare] = useState(false);
  const [critique, setCritique] = useState<ChunkCritiqueResponse | null>(null);
  const [saveToast, setSaveToast] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (trackedSentenceId !== sentence.id) {
    setTrackedSentenceId(sentence.id);
    setSplits(initialSplits);
    setCritique(null);
    setSaveToast(null);
    setActionError(null);
  }

  const saveMutation = useMutation({
    mutationFn: (nextSplits: number[]) =>
      api.saveUserChunks(sentence.id, filterValidSplits(sentence.tokens, nextSplits)),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      setActionError(null);
      setSaveToast('已保存为我的意群切分');
      setTimeout(() => setSaveToast(null), 2500);
      onSaved();
    },
    onError: (err) => {
      setSaveToast(null);
      setActionError(err instanceof Error ? err.message : '保存意群切分失败');
    }
  });

  const resetMutation = useMutation({
    mutationFn: () => api.switchChunkSource(sentence.id, 'ai', true),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      setActionError(null);
      setSplits([]);
      setCritique(null);
      setSaveToast('已恢复为 AI 切分');
      setTimeout(() => setSaveToast(null), 2500);
      onSaved();
    },
    onError: (err) => {
      setSaveToast(null);
      setActionError(err instanceof Error ? err.message : '恢复 AI 切分失败');
    }
  });

  const critiqueMutation = useMutation({
    mutationFn: (draftSplits: number[]) =>
      api.critiqueUserChunks(sentence.id, filterValidSplits(sentence.tokens, draftSplits)),
    onMutate: () => setActionError(null),
    onSuccess: (res) => {
      setActionError(null);
      setCritique(res);
      setShowAiCompare(true);
      onSaved();
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : 'AI 点评请求失败');
    }
  });

  const splitSet = useMemo(() => new Set(splits), [splits]);
  const aiSplitSet = useMemo(
    () => new Set(chunksToSplitIndices(sentence.aiChunks)),
    [sentence.aiChunks]
  );

  const diffByBoundary = useMemo(() => {
    const map = new Map<number, ChunkCritiqueResponse['diffs'][number]>();
    if (critique) {
      for (const d of critique.diffs) {
        map.set(d.splitAfter, d);
      }
    }
    return map;
  }, [critique]);

  const toggleSplitAfter = (tokenIdx: number) => {
    if (isForbiddenSplitSlot(sentence.tokens, tokenIdx)) return;
    setCritique(null);
    setSplits((prev) =>
      prev.includes(tokenIdx)
        ? prev.filter((i) => i !== tokenIdx)
        : [...prev, tokenIdx].sort((a, b) => a - b)
    );
  };

  const userPreviewChunks = useMemo(
    () => splitIndicesToChunks(sentence.tokens.length, filterValidSplits(sentence.tokens, splits)),
    [sentence.tokens, splits]
  );

  const aiReferenceChunks = critique?.sentence.aiChunks ?? sentence.aiChunks;

  return (
    <div
      className="my-4 rounded-2xl border-2 p-4 sm:p-5 space-y-4 shadow-sm"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--accent-primary)'
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--accent-primary)' }}>
          <Scissors className="w-4 h-4" />
          <span>手动划分意群 · 点击词间空隙添加或取消「/」分隔符</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="min-w-8 min-h-8 flex items-center justify-center rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer"
          aria-label="退出此句编辑"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div
        className="rounded-xl p-4 border font-reading-serif text-lg sm:text-xl leading-loose flex flex-wrap items-center gap-y-2"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)'
        }}
      >
        {groupGluedTokens(sentence.tokens).map((unit) => {
          const idx = unit.endIndex;
          const allowSplit = unit.allowSplitAfter;
          const activeSplit = allowSplit && splitSet.has(idx);
          const diff = diffByBoundary.get(idx);

          let gapBg = 'transparent';
          let gapColor = 'var(--text-muted)';
          let gapLabel = '·';

          if (activeSplit) {
            if (diff?.status === 'breaks_phrase') {
              gapBg = 'rgba(239, 68, 68, 0.16)';
              gapColor = 'var(--tone-danger)';
              gapLabel = '/';
            } else if (diff?.status === 'exact') {
              gapBg = 'rgba(15, 118, 110, 0.16)';
              gapColor = 'var(--accent-primary)';
              gapLabel = '/';
            } else {
              gapBg = 'var(--accent-soft)';
              gapColor = 'var(--accent-primary)';
              gapLabel = '/';
            }
          } else if (allowSplit && showAiCompare && aiSplitSet.has(idx)) {
            gapBg = 'rgba(217, 119, 6, 0.12)';
            gapColor = 'var(--tone-warn)';
            gapLabel = '┆';
          }

          return (
            <span key={idx} className="inline-flex items-center whitespace-nowrap">
              <span className="px-0.5 select-none">{unit.text}</span>
              {allowSplit && (
                <button
                  type="button"
                  onClick={() => toggleSplitAfter(idx)}
                  aria-label="切换意群切分点"
                  title={
                    diff?.status === 'breaks_phrase'
                      ? `警告：此处拆散了词组 "${diff.brokenPhrase}"（点击取消分隔）`
                      : activeSplit
                        ? '点击取消此处分隔符'
                        : '点击在此处添加意群分隔符 /'
                  }
                  className="mx-0.5 min-w-7 h-8 rounded-md font-sans text-sm font-bold flex items-center justify-center cursor-pointer transition-colors duration-150 hover:bg-teal-700/15"
                  style={{
                    backgroundColor: gapBg,
                    color: gapColor
                  }}
                >
                  {gapLabel}
                </button>
              )}
            </span>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={saveMutation.isPending}
          onClick={() => saveMutation.mutate(splits)}
          className="btn-primary py-1.5 px-3 text-xs"
        >
          {saveMutation.isPending ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Check className="w-3.5 h-3.5" />
          )}
          <span>保存我的切分</span>
        </button>

        <button
          type="button"
          disabled={critiqueMutation.isPending}
          onClick={() => critiqueMutation.mutate(splits)}
          className="btn-secondary py-1.5 px-3 text-xs"
        >
          {critiqueMutation.isPending ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
          )}
          <span>请 AI 点评我的切分</span>
        </button>

        {aiReferenceChunks && aiReferenceChunks.length > 0 && (
          <button
            type="button"
            onClick={() => setShowAiCompare((v) => !v)}
            className="btn-secondary py-1.5 px-3 text-xs"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>{showAiCompare ? '收起 AI 对比' : '对比 AI 切分'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            setSplits([]);
            setCritique(null);
          }}
          className="btn-secondary py-1.5 px-2.5 text-xs"
          title="清空所有分隔符重新练习"
        >
          <Eraser className="w-3.5 h-3.5" />
          <span>清空</span>
        </button>

        {sentence.userChunks && (
          <button
            type="button"
            disabled={resetMutation.isPending}
            onClick={() => resetMutation.mutate()}
            className="btn-secondary py-1.5 px-2.5 text-xs ml-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>恢复 AI 切分</span>
          </button>
        )}

        {saveToast && (
          <span className="text-xs font-medium" style={{ color: 'var(--accent-primary)' }}>
            {saveToast}
          </span>
        )}
      </div>

      {actionError && (
        <div className="rounded-xl px-3 py-2 border border-red-500/30 bg-red-500/10 text-red-600 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="break-words">{actionError}</span>
        </div>
      )}

      {showAiCompare && aiReferenceChunks && (
        <div
          className="rounded-xl p-3.5 border space-y-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)'
          }}
        >
          <div className="font-semibold text-secondary">双轨切分对比</div>
          <div className="space-y-1.5 font-reading-serif text-sm">
            <div>
              <span className="font-sans text-[11px] font-semibold px-1.5 py-0.5 rounded mr-2" style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}>
                我的切分
              </span>
              <span>
                {userPreviewChunks
                  .map((c) => joinTokens(sentence.tokens.slice(c.start, c.end + 1)))
                  .join(' / ')}
              </span>
            </div>
            <div>
              <span className="font-sans text-[11px] font-semibold px-1.5 py-0.5 rounded mr-2 bg-amber-500/15 text-amber-800 dark:text-amber-300">
                AI 参考
              </span>
              <span>
                {aiReferenceChunks
                  .map((c) => joinTokens(sentence.tokens.slice(c.start, c.end + 1)))
                  .join(' / ')}
              </span>
            </div>
          </div>
        </div>
      )}

      {critique && (
        <div
          className="rounded-xl p-4 border space-y-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-strong)'
          }}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span
                className="text-base font-bold px-2.5 py-0.5 rounded-lg"
                style={{
                  backgroundColor:
                    critique.score >= 80
                      ? 'var(--accent-soft)'
                      : critique.score >= 60
                        ? 'rgba(217, 119, 6, 0.16)'
                        : 'rgba(239, 68, 68, 0.15)',
                  color:
                    critique.score >= 80
                      ? 'var(--accent-primary)'
                      : critique.score >= 60
                        ? 'var(--tone-warn)'
                        : 'var(--tone-danger)'
                }}
              >
                {critique.score} 分
              </span>
              <span className="font-semibold text-primary">
                {critique.source === 'ai' ? 'AI 意群教练点评' : '本地结构点评'}
              </span>
            </div>
            <span className="text-muted">
              参考边界命中：{critique.comparison.exactMatches}/{critique.comparison.aiSplits}
            </span>
          </div>

          <p className="text-sm text-primary leading-relaxed m-0">{critique.summary}</p>

          {critique.brokenPhrases.length > 0 && (
            <div className="rounded-xl p-3 bg-red-500/10 border border-red-500/25 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-red-700 dark:text-red-400">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>检测到拆散固定词组：</span>
              </div>
              {critique.brokenPhrases.map((bp, i) => (
                <div key={i} className="text-red-700/90 dark:text-red-300 leading-relaxed">
                  <strong>“{bp.phrase}”</strong> — {bp.reason}
                </div>
              ))}
            </div>
          )}

          {critique.tips.length > 0 && (
            <ul className="m-0 pl-4 space-y-1 text-secondary">
              {critique.tips.map((tip, i) => (
                <li key={i}>{tip}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
