import { useEffect, useMemo, useRef, useState } from 'react';
import type { WordRootMorpheme, WordRootSibling, WordRootsInfo } from '@readbook/shared';
import { GitBranch, Loader2, Sparkles, X } from 'lucide-react';
import { api } from '../lib/api';

interface WordRootsPanelProps {
  word: string;
  sentenceContext?: string;
  wordRoots?: WordRootsInfo | null;
  canAnalyzeWithAi?: boolean;
  compact?: boolean;
}

const MORPHEME_PRIORITY: Record<WordRootMorpheme['kind'], number> = {
  root: 0,
  prefix: 1,
  suffix: 2
};

function collectSiblingWords(roots: WordRootsInfo, currentWord: string): WordRootSibling[] {
  const selfWords = new Set(
    [currentWord, roots.word, roots.lemma]
      .filter(Boolean)
      .map((item) => item.trim().toLowerCase())
  );
  const seen = new Set<string>();
  const result: WordRootSibling[] = [];

  const pushSibling = (sibling: WordRootSibling): boolean => {
    const normalized = sibling.word.trim().toLowerCase();
    if (!normalized || selfWords.has(normalized) || seen.has(normalized)) return false;
    seen.add(normalized);
    result.push(sibling);
    return result.length >= 6;
  };

  for (const sibling of roots.siblings ?? []) {
    if (pushSibling(sibling)) return result;
  }

  const sorted = [...roots.morphemes].sort(
    (a, b) => MORPHEME_PRIORITY[a.kind] - MORPHEME_PRIORITY[b.kind]
  );
  for (const morpheme of sorted) {
    for (const sibling of morpheme.siblings ?? []) {
      if (pushSibling(sibling)) return result;
    }
  }
  return result;
}

export function WordRootsPanel({
  word,
  sentenceContext,
  wordRoots,
  canAnalyzeWithAi = false,
  compact = false
}: WordRootsPanelProps) {
  const [aiRoots, setAiRoots] = useState<WordRootsInfo | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedSibling, setSelectedSibling] = useState<WordRootSibling | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    requestIdRef.current += 1;
    setSelectedSibling(null);
    setAiRoots(null);
    setError(null);
    setAnalyzing(false);
  }, [word]);

  const activeRoots = wordRoots ?? aiRoots;

  const origins = useMemo(() => {
    if (!activeRoots) return [];
    const list =
      activeRoots.origins && activeRoots.origins.length > 0
        ? activeRoots.origins
        : activeRoots.morphemes.map((m) => m.origin?.trim()).filter(Boolean);
    return Array.from(new Set(list)).slice(0, 3);
  }, [activeRoots]);

  const siblings = useMemo(
    () => (activeRoots ? collectSiblingWords(activeRoots, word) : []),
    [activeRoots, word]
  );

  const handleAnalyzeWithAi = async () => {
    if (analyzing || !word.trim()) return;
    const requestId = ++requestIdRef.current;
    setAnalyzing(true);
    setError(null);
    try {
      const result = await api.analyzeWordRoots({
        word,
        sentenceContext
      });
      if (requestIdRef.current !== requestId) return;
      setAiRoots(result);
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setError(err instanceof Error ? err.message : 'AI 词根拆解失败');
    } finally {
      if (requestIdRef.current === requestId) {
        setAnalyzing(false);
      }
    }
  };

  if (!activeRoots) {
    if (!canAnalyzeWithAi) return null;
    return (
      <div className="space-y-1.5">
        <button
          type="button"
          disabled={analyzing}
          onClick={(e) => {
            e.stopPropagation();
            void handleAnalyzeWithAi();
          }}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors disabled:opacity-60"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--accent-primary)'
          }}
        >
          {analyzing ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <GitBranch className="w-3 h-3" />
          )}
          <span>{analyzing ? '正在拆解英文词根...' : '拆解英文词根'}</span>
        </button>
        {error && <div className="text-[11px] text-red-600">{error}</div>}
      </div>
    );
  }

  if (activeRoots.morphemes.length === 0 && !activeRoots.etymology) {
    return null;
  }

  return (
    <div
      className={`rounded-xl border text-xs space-y-2 ${compact ? 'p-2.5' : 'p-3'}`}
      style={{
        backgroundColor: 'var(--bg-canvas)',
        borderColor: 'var(--border-subtle)'
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
          <GitBranch className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />
          <span>词根与词源</span>
        </span>
        <div className="flex items-center gap-1 flex-wrap" lang="en">
          {origins.map((origin) => (
            <span
              key={origin}
              className="px-1.5 py-0.5 rounded text-[10px] font-medium"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--text-secondary)'
              }}
            >
              {origin}
            </span>
          ))}
          {activeRoots.source === 'ai_roots' && (
            <span
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent-primary)'
              }}
            >
              <Sparkles className="w-2.5 h-2.5" />
              <span>AI</span>
            </span>
          )}
        </div>
      </div>

      {activeRoots.morphemes.length > 0 && (
        <div className="space-y-1" lang="en">
          {activeRoots.morphemes.map((morpheme, idx) => (
            <div
              key={`${morpheme.part}-${idx}`}
              className="flex items-baseline gap-1.5 flex-wrap leading-snug"
            >
              <span
                className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide shrink-0"
                style={
                  morpheme.kind === 'root'
                    ? {
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent-primary)'
                      }
                    : {
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--text-muted)'
                      }
                }
              >
                {morpheme.kind}
              </span>
              <span className="font-reading-mono font-bold text-primary">{morpheme.part}</span>
              <span className="text-secondary">{morpheme.meaning}</span>
            </div>
          ))}
        </div>
      )}

      {activeRoots.etymology && (
        <p
          lang="en"
          className={`text-[11.5px] leading-relaxed text-secondary m-0 ${
            activeRoots.morphemes.length > 0 ? 'pt-1.5 border-t' : ''
          }`}
          style={
            activeRoots.morphemes.length > 0
              ? { borderColor: 'var(--border-subtle)' }
              : undefined
          }
        >
          {activeRoots.etymology}
        </p>
      )}

      {siblings.length > 0 && (
        <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[10px] font-medium text-muted shrink-0">同源关联词</span>
            {siblings.map((sibling) => {
              const isSelected =
                selectedSibling?.word.toLowerCase() === sibling.word.toLowerCase();
              return (
                <button
                  key={sibling.word}
                  type="button"
                  lang="en"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedSibling((prev) =>
                      prev?.word.toLowerCase() === sibling.word.toLowerCase() ? null : sibling
                    );
                  }}
                  className="px-2 py-0.5 rounded-full border text-[11px] font-medium cursor-pointer transition-colors"
                  style={
                    isSelected
                      ? {
                          borderColor: 'var(--accent-primary)',
                          backgroundColor: 'var(--accent-soft)',
                          color: 'var(--accent-primary)'
                        }
                      : {
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)'
                        }
                  }
                >
                  {sibling.word}
                </button>
              );
            })}
          </div>

          {selectedSibling && (
            <div
              className="rounded-lg px-2.5 py-2 border space-y-0.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)'
              }}
            >
              <div className="flex items-center justify-between gap-2" lang="en">
                <div className="flex items-baseline gap-1.5 flex-wrap min-w-0">
                  <span className="font-reading-serif font-bold text-xs text-primary">
                    {selectedSibling.word}
                  </span>
                  {selectedSibling.phonetic && (
                    <span className="font-mono text-[11px] text-muted">
                      /{selectedSibling.phonetic}/
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="关闭同源词释义"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedSibling(null);
                  }}
                  className="min-w-7 min-h-7 flex items-center justify-center rounded text-muted hover:text-primary cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-[11px] text-secondary leading-snug" lang="en">
                {selectedSibling.meaning}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
