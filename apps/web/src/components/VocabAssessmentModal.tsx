import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { VocabAssessmentResult, VocabProfile } from '@readbook/shared';
import { X, GraduationCap, Loader2, Check, RotateCcw } from 'lucide-react';
import { api } from '../lib/api';

interface VocabAssessmentModalProps {
  open: boolean;
  onClose: () => void;
  onApplied?: (profile: VocabProfile, result: VocabAssessmentResult) => void;
}

export function VocabAssessmentModal({
  open,
  onClose,
  onApplied
}: VocabAssessmentModalProps) {
  const queryClient = useQueryClient();
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Array<{ id: string; known: 'known' | 'fuzzy' | 'unknown' }>>([]);
  const [result, setResult] = useState<VocabAssessmentResult | null>(null);

  const wordsQuery = useQuery({
    queryKey: ['assessment-words'],
    queryFn: api.getAssessmentWords,
    enabled: open
  });

  const submitMutation = useMutation({
    mutationFn: api.submitVocabAssessment,
    onSuccess: (res) => {
      setResult(res.result);
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      onApplied?.(res.vocabProfile, res.result);
    }
  });

  if (!open) return null;

  const items = wordsQuery.data?.items ?? [];
  const current = items[index];

  const handleAnswer = (known: 'known' | 'fuzzy' | 'unknown') => {
    if (!current) return;
    const nextAnswers = [...answers, { id: current.id, known }];
    setAnswers(nextAnswers);
    if (index + 1 >= items.length) {
      submitMutation.mutate({ answers: nextAnswers, applyToProfile: true });
    } else {
      setIndex((i) => i + 1);
    }
  };

  const reset = () => {
    setIndex(0);
    setAnswers([]);
    setResult(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="surface-card rounded-3xl w-full max-w-lg p-6 sm:p-7 shadow-2xl space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <GraduationCap className="w-5 h-5" style={{ color: 'var(--accent-primary)' }} />
            <h3 className="text-base font-bold m-0">2 分钟自适应词汇量快测</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted hover:text-primary cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {wordsQuery.isLoading || submitMutation.isPending ? (
          <div className="py-12 flex items-center justify-center gap-2 text-sm text-secondary">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>{submitMutation.isPending ? '正在评估并更新你的词汇量画像...' : '加载测评词库...'}</span>
          </div>
        ) : result ? (
          <div className="space-y-5">
            <div
              className="rounded-2xl p-6 text-center space-y-2 border"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-primary)'
              }}
            >
              <div className="text-xs font-semibold" style={{ color: 'var(--accent-primary)' }}>
                评估完成 · 已自动更新到你的词汇量画像
              </div>
              <div className="text-3xl font-bold tracking-tight">
                约 {result.estimatedVocabSize.toLocaleString()} 词
              </div>
              <div className="text-sm font-semibold">
                推荐等级：CEFR {result.recommendedCefr}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-secondary">各难度层级掌握分布</div>
              {result.breakdown.map((b) => {
                const pct = b.total > 0 ? Math.round((b.known / b.total) * 100) : 0;
                return (
                  <div key={b.level} className="flex items-center gap-3 text-xs">
                    <span className="w-8 font-bold text-secondary">{b.level}</span>
                    <div
                      className="flex-1 h-2 rounded-full overflow-hidden"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${pct}%`, backgroundColor: 'var(--accent-primary)' }}
                      />
                    </div>
                    <span className="w-12 text-right text-muted">
                      {b.known}/{b.total}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button type="button" onClick={reset} className="btn-secondary text-xs">
                <RotateCcw className="w-3.5 h-3.5" />
                <span>重新测试</span>
              </button>
              <button type="button" onClick={onClose} className="btn-primary text-xs">
                <Check className="w-3.5 h-3.5" />
                <span>按此水平去创作</span>
              </button>
            </div>
          </div>
        ) : current ? (
          <div className="space-y-5">
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-muted">
                <span>请凭第一反应判断是否认识（无需纠结）</span>
                <span>
                  {index + 1} / {items.length}
                </span>
              </div>
              <div
                className="h-1.5 rounded-full overflow-hidden"
                style={{ backgroundColor: 'var(--bg-subtle)' }}
              >
                <div
                  className="h-full rounded-full transition-all duration-200"
                  style={{
                    width: `${((index + 1) / items.length) * 100}%`,
                    backgroundColor: 'var(--accent-primary)'
                  }}
                />
              </div>
            </div>

            <div
              className="rounded-2xl p-6 text-center space-y-2.5 border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)'
              }}
            >
              <span
                className="inline-block text-[10px] font-bold px-2 py-0.5 rounded-full"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
              >
                {current.cefr} 词频带
              </span>
              <div className="font-reading-serif text-3xl font-bold">{current.word}</div>
              <div className="font-reading-serif text-sm text-secondary italic">
                “{current.samplePhrase}”
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => handleAnswer('unknown')}
                className="rounded-xl py-3 border text-xs font-semibold cursor-pointer hover:bg-red-500/10 transition-colors"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--bg-canvas)'
                }}
              >
                不认识
              </button>
              <button
                type="button"
                onClick={() => handleAnswer('fuzzy')}
                className="rounded-xl py-3 border text-xs font-semibold cursor-pointer hover:bg-amber-500/10 transition-colors"
                style={{
                  borderColor: 'var(--phrase-border)',
                  color: 'var(--tone-warn)',
                  backgroundColor: 'var(--bg-canvas)'
                }}
              >
                有点印象
              </button>
              <button
                type="button"
                onClick={() => handleAnswer('known')}
                className="rounded-xl py-3 border text-xs font-semibold cursor-pointer transition-colors"
                style={{
                  borderColor: 'var(--accent-primary)',
                  backgroundColor: 'var(--accent-soft)',
                  color: 'var(--accent-primary)'
                }}
              >
                一眼认识
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
