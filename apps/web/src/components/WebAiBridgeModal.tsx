import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ActivePreprocessMode,
  StudioWebImportResponse,
  StudioWebTaskInput,
  StudioWebTaskKind
} from '@readbook/shared';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
  X
} from 'lucide-react';
import { api } from '../lib/api';

export type WebAiBridgeTarget =
  | {
      type: 'chapter_preprocess';
      bookId: string;
      chapterIndex: number;
      initialMode?: ActivePreprocessMode;
      onImported: () => void;
    }
  | {
      type: 'studio';
      task: StudioWebTaskInput;
      onCompleted: (result: StudioWebImportResponse) => void;
    };

export interface WebAiBridgeModalProps {
  target: WebAiBridgeTarget | null;
  onClose: () => void;
}

type CopyStatus = 'idle' | 'copied' | 'failed';

type ImportStatus =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'succeeded'; summary: string }
  | { kind: 'failed'; message: string };

const WEB_AI_PROVIDERS = [
  { name: 'Gemini', url: 'https://gemini.google.com/app' },
  { name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { name: 'Claude', url: 'https://claude.ai/new' },
  { name: 'DeepSeek', url: 'https://chat.deepseek.com/' }
] as const;

const PREPROCESS_MODES: ReadonlyArray<{
  id: ActivePreprocessMode;
  label: string;
  desc: string;
}> = [
  { id: 'light', label: '轻量', desc: '意群 + 词组' },
  { id: 'standard', label: '标准', desc: '含全句翻译' },
  { id: 'deep', label: '深度', desc: '含语法主干' }
];

const STUDIO_KIND_LABELS: Record<StudioWebTaskKind, string> = {
  article: '网页 AI 免 Key 生成分级文章',
  novel_outline: '第 1 步 · 网页 AI 定总控大纲与全书词表',
  novel_create: '网页 AI 免 Key 创建连载小说',
  novel_continue: '网页 AI 免 Key 续写下一章'
};

function fallbackCopyText(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return fallbackCopyText(text);
    }
  }
  return fallbackCopyText(text);
}

interface PromptStepOneProps {
  prompt: string;
  badgeText?: string;
}

function PromptStepOne({ prompt, badgeText }: PromptStepOneProps) {
  const [previewOpen, setPreviewOpen] = useState(true);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle');
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopyStatus('idle');
    if (copyTimerRef.current) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [prompt]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(prompt);
    if (copyTimerRef.current) {
      window.clearTimeout(copyTimerRef.current);
    }
    setCopyStatus(ok ? 'copied' : 'failed');
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopyStatus('idle');
    }, 2000);
  };

  return (
    <div
      className="rounded-2xl p-4 border space-y-3"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        borderColor: 'var(--border-subtle)'
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span
            className="text-[11px] font-bold px-2 py-0.5 rounded-full"
            style={{
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent-primary)'
            }}
          >
            第 1 步 · 复制提示词
          </span>
          {badgeText && (
            <span
              className="text-[11px] font-medium px-2 py-0.5 rounded-full border text-secondary"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)'
              }}
            >
              {badgeText}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setPreviewOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-primary cursor-pointer"
        >
          <span>{previewOpen ? '收起预览' : '展开预览'}</span>
          {previewOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {previewOpen && (
        <pre
          className="m-0 max-h-40 overflow-y-auto rounded-xl p-3 border font-mono text-xs leading-relaxed whitespace-pre-wrap break-words select-all"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)'
          }}
        >
          {prompt}
        </pre>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5">
        <button type="button" onClick={handleCopy} className="btn-primary py-2 px-4 text-xs">
          {copyStatus === 'copied' ? (
            <>
              <Check className="w-4 h-4" />
              <span>已复制提示词</span>
            </>
          ) : (
            <>
              <Copy className="w-4 h-4" />
              <span>一键复制提示词</span>
            </>
          )}
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted mr-0.5">前往粘贴：</span>
          {WEB_AI_PROVIDERS.map((provider) => (
            <a
              key={provider.name}
              href={provider.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium no-underline text-secondary hover:text-primary transition-colors"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)'
              }}
            >
              <span>{provider.name}</span>
              <ExternalLink className="w-3 h-3 opacity-70" />
            </a>
          ))}
        </div>
      </div>

      {copyStatus === 'failed' && (
        <div className="text-[11px] text-[color:var(--tone-warn)]">
          当前浏览器限制自动复制，请展开上方预览框全选后手动复制（Ctrl/Cmd + C）。
        </div>
      )}
    </div>
  );
}

interface ResponseStepTwoProps {
  rawResponse: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  submitLabel: string;
  submittingLabel: string;
  importStatus: ImportStatus;
}

function ResponseStepTwo({
  rawResponse,
  onChange,
  onSubmit,
  submitLabel,
  submittingLabel,
  importStatus
}: ResponseStepTwoProps) {
  const isSubmitting = importStatus.kind === 'submitting';

  return (
    <div
      className="rounded-2xl p-4 border space-y-3"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        borderColor: 'var(--border-subtle)'
      }}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span
          className="text-[11px] font-bold px-2 py-0.5 rounded-full"
          style={{
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent-primary)'
          }}
        >
          第 2 步 · 粘贴 AI 回复并入库
        </span>
        <span className="text-[11px] text-muted">
          自动剥离 Markdown 代码块与 &lt;think&gt; 推理标签
        </span>
      </div>

      <textarea
        rows={6}
        value={rawResponse}
        disabled={isSubmitting}
        onChange={(e) => onChange(e.target.value)}
        placeholder="直接粘贴网页 AI 的完整回复即可（即使包含 ```json 代码块、<think> 思考过程或前后说明文字，系统也会自动提取并校验 JSON）..."
        className="input-editorial font-mono text-xs leading-relaxed resize-y"
        style={{ backgroundColor: 'var(--bg-surface)' }}
      />

      {importStatus.kind === 'failed' && (
        <div className="rounded-xl px-3 py-2 border border-red-500/30 bg-red-500/10 text-red-600 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="leading-relaxed break-words">{importStatus.message}</span>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 pt-0.5">
        {rawResponse.trim().length > 0 ? (
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onChange('')}
            className="text-xs text-muted hover:text-primary cursor-pointer"
          >
            清空粘贴区
          </button>
        ) : (
          <span />
        )}

        <button
          type="button"
          disabled={!rawResponse.trim() || isSubmitting}
          onClick={onSubmit}
          className="btn-primary py-2 px-5 text-xs"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{submittingLabel}</span>
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4" />
              <span>{submitLabel}</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}

interface ChapterPreprocessBodyProps {
  target: Extract<WebAiBridgeTarget, { type: 'chapter_preprocess' }>;
  onClose: () => void;
  onImportingChange: (importing: boolean) => void;
}

function ChapterPreprocessBody({
  target,
  onClose,
  onImportingChange
}: ChapterPreprocessBodyProps) {
  const [mode, setMode] = useState<ActivePreprocessMode>(target.initialMode ?? 'standard');
  const [onlyPending, setOnlyPending] = useState(true);
  const [packetIdx, setPacketIdx] = useState(0);
  const [rawResponse, setRawResponse] = useState('');
  const [importStatus, setImportStatus] = useState<ImportStatus>({ kind: 'idle' });

  const promptQuery = useQuery({
    queryKey: ['chapter-web-prompt', target.bookId, target.chapterIndex, mode, onlyPending],
    queryFn: () =>
      api.getChapterWebPrompt({
        bookId: target.bookId,
        chapterIndex: target.chapterIndex,
        mode,
        onlyPending
      })
  });

  const data = promptQuery.data;
  const packets = data?.packets ?? [];
  const safePacketIdx = Math.min(packetIdx, Math.max(0, packets.length - 1));
  const activePacket = packets[safePacketIdx];
  const isSubmitting = importStatus.kind === 'submitting';

  const handleImport = async () => {
    if (!activePacket || !rawResponse.trim() || isSubmitting) return;
    setImportStatus({ kind: 'submitting' });
    onImportingChange(true);
    try {
      const res = await api.importChapterWebResponse({
        bookId: target.bookId,
        chapterIndex: target.chapterIndex,
        mode,
        sentenceIds: activePacket.sentenceIds,
        force: !onlyPending,
        rawResponse
      });
      target.onImported();
      setRawResponse('');
      setImportStatus({
        kind: 'succeeded',
        summary: `本次成功导入 ${res.importedCount} 句${res.glossaryCount ? `（含 ${res.glossaryCount} 条语境词表）` : ''} · 本章剩余 ${res.remainingPendingInChapter} 句待分析`
      });
      if (onlyPending) {
        setPacketIdx(0);
        await promptQuery.refetch();
      } else if (safePacketIdx + 1 < packets.length) {
        setPacketIdx(safePacketIdx + 1);
      }
    } catch (err) {
      setImportStatus({
        kind: 'failed',
        message: err instanceof Error ? err.message : '解析并导入本章失败'
      });
    } finally {
      onImportingChange(false);
    }
  };

  return (
    <div className="space-y-4">
      {data && (
        <div className="text-xs text-muted truncate">
          《{data.bookTitle}》 · 第 {data.chapterIndex + 1} 章 {data.chapterTitle}
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="grid grid-cols-3 gap-1.5 flex-1">
          {PREPROCESS_MODES.map((m) => {
            const active = mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setMode(m.id);
                  setPacketIdx(0);
                }}
                className="rounded-xl px-2.5 py-2 text-left border cursor-pointer transition-colors"
                style={{
                  borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                }}
              >
                <div className="text-xs font-bold">{m.label}</div>
                <div className="text-[10px] text-muted truncate">{m.desc}</div>
              </button>
            );
          })}
        </div>

        <div
          className="inline-flex p-0.5 rounded-xl border text-xs font-medium self-start sm:self-auto shrink-0"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
        >
          {(
            [
              { value: true, label: '仅未达标句' },
              { value: false, label: '重跑全章' }
            ] as const
          ).map((opt) => (
            <button
              key={String(opt.value)}
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                setOnlyPending(opt.value);
                setPacketIdx(0);
              }}
              className="px-3 py-1.5 rounded-lg cursor-pointer transition-colors"
              style={
                onlyPending === opt.value
                  ? { backgroundColor: 'var(--bg-surface)', color: 'var(--accent-primary)' }
                  : { color: 'var(--text-secondary)' }
              }
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {importStatus.kind === 'succeeded' && (
        <div className="rounded-xl px-3.5 py-2.5 border border-teal-700/30 bg-teal-700/10 text-xs flex items-center gap-2 font-medium">
          <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
          <span>{importStatus.summary}</span>
        </div>
      )}

      {promptQuery.isLoading ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-secondary">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>正在组装本章提示词分包...</span>
        </div>
      ) : promptQuery.isError || !data ? (
        <div className="rounded-2xl p-4 border border-red-500/30 bg-red-500/10 text-xs space-y-2.5">
          <div className="text-red-600 flex items-center gap-1.5 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{promptQuery.error instanceof Error ? promptQuery.error.message : '生成提示词失败'}</span>
          </div>
          <button type="button" onClick={() => promptQuery.refetch()} className="btn-secondary py-1.5 px-3 text-xs">
            <RefreshCw className="w-3.5 h-3.5" />
            <span>重试</span>
          </button>
        </div>
      ) : packets.length === 0 ? (
        <div
          className="rounded-2xl p-6 border text-center space-y-3"
          style={{ backgroundColor: 'var(--accent-soft)', borderColor: 'var(--accent-primary)' }}
        >
          <CheckCircle2 className="w-8 h-8 mx-auto" style={{ color: 'var(--accent-primary)' }} />
          <div className="space-y-1">
            <div className="text-sm font-bold">
              本章全部 {data.totalSentencesInChapter} 句均已达到当前分析等级
            </div>
            <p className="text-xs text-secondary m-0">
              点击正文任意单词或句子即可直接查看意群切分、词组与释义。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => {
                setOnlyPending(false);
                setPacketIdx(0);
              }}
              className="btn-secondary py-1.5 px-3.5 text-xs"
            >
              切换到重跑全章
            </button>
            <button type="button" onClick={onClose} className="btn-primary py-1.5 px-4 text-xs">
              返回阅读
            </button>
          </div>
        </div>
      ) : (
        <>
          {packets.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {packets.map((pkt, idx) => {
                const active = idx === safePacketIdx;
                return (
                  <button
                    key={pkt.packetIndex}
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setPacketIdx(idx)}
                    className="px-2.5 py-1 rounded-full border text-[11px] font-semibold cursor-pointer transition-colors"
                    style={{
                      borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                      color: active ? 'var(--accent-primary)' : 'var(--text-secondary)'
                    }}
                  >
                    第 {idx + 1}/{packets.length} 包 ({pkt.sentenceCount}句)
                  </button>
                );
              })}
            </div>
          )}

          {activePacket && (
            <>
              <PromptStepOne
                prompt={activePacket.prompt}
                badgeText={`本包 ${activePacket.sentenceCount} 句 · 待处理 ${data.targetSentenceCount}/${data.totalSentencesInChapter} 句`}
              />
              <ResponseStepTwo
                rawResponse={rawResponse}
                onChange={setRawResponse}
                onSubmit={handleImport}
                submitLabel="解析并导入本章"
                submittingLabel="正在解析并导入本章..."
                importStatus={importStatus}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}

interface StudioTaskBodyProps {
  target: Extract<WebAiBridgeTarget, { type: 'studio' }>;
  onImportingChange: (importing: boolean) => void;
}

function StudioTaskBody({ target, onImportingChange }: StudioTaskBodyProps) {
  const queryClient = useQueryClient();
  const [rawResponse, setRawResponse] = useState('');
  const [importStatus, setImportStatus] = useState<ImportStatus>({ kind: 'idle' });

  const promptQuery = useQuery({
    queryKey: ['studio-web-prompt', target.task],
    queryFn: () => api.getStudioWebPrompt(target.task),
    staleTime: 0,
    gcTime: 0
  });

  const data = promptQuery.data;

  const handleImport = async () => {
    if (!rawResponse.trim() || importStatus.kind === 'submitting') return;
    setImportStatus({ kind: 'submitting' });
    onImportingChange(true);
    try {
      const res = await api.importStudioWebResponse({
        task: target.task,
        rawResponse
      });
      queryClient.removeQueries({ queryKey: ['studio-web-prompt'] });
      setRawResponse('');
      setImportStatus({ kind: 'idle' });
      target.onCompleted(res);
    } catch (err) {
      setImportStatus({
        kind: 'failed',
        message: err instanceof Error ? err.message : '解析并入库失败'
      });
    } finally {
      onImportingChange(false);
    }
  };

  if (promptQuery.isLoading) {
    return (
      <div className="py-10 flex items-center justify-center gap-2 text-xs text-secondary">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>正在按你的词汇量画像组装创作提示词...</span>
      </div>
    );
  }

  if (promptQuery.isError || !data) {
    return (
      <div className="rounded-2xl p-4 border border-red-500/30 bg-red-500/10 text-xs space-y-2.5">
        <div className="text-red-600 flex items-center gap-1.5 font-medium">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{promptQuery.error instanceof Error ? promptQuery.error.message : '生成提示词失败'}</span>
        </div>
        <button type="button" onClick={() => promptQuery.refetch()} className="btn-secondary py-1.5 px-3 text-xs">
          <RefreshCw className="w-3.5 h-3.5" />
          <span>重试</span>
        </button>
      </div>
    );
  }

  const isOutlineTask = target.task.kind === 'novel_outline';
  const showChunkBadge = !isOutlineTask && target.task.params.annotateChunks !== false;

  return (
    <div className="space-y-4">
      {data.recommendedModelHint && (
        <div
          className="rounded-xl px-3.5 py-2.5 border text-xs leading-relaxed flex items-start gap-2"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)'
          }}
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--accent-primary)' }} />
          <span>{data.recommendedModelHint}</span>
        </div>
      )}

      <div
        className="rounded-2xl p-3.5 border space-y-2.5 text-xs"
        style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-primary">{data.titleHint}</span>
          {showChunkBadge && (
            <span
              className="text-[11px] font-semibold px-2 py-0.5 rounded-full"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
            >
              一步附带意群 · 词组 · 语境词表 · 译文 · 语法
            </span>
          )}
          {data.nextChapterNumber !== undefined && (
            <span
              className="text-[11px] font-semibold px-2 py-0.5 rounded-full"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
            >
              {data.nextChapterNumber === 1 ? '写第 1 章' : `续写第 ${data.nextChapterNumber} 章`}
            </span>
          )}
        </div>

        {data.chapterPlannedEvents && data.chapterPlannedEvents.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-secondary">本章大纲关键事件</div>
            <ol className="m-0 pl-4 space-y-0.5 text-[11px] text-secondary leading-relaxed list-decimal">
              {data.chapterPlannedEvents.map((ev, idx) => (
                <li key={idx}>{ev}</li>
              ))}
            </ol>
          </div>
        )}

        {data.chapterNewVocab && data.chapterNewVocab.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted">
              本章新引入目标词 ({data.chapterNewVocab.length})：
            </span>
            {data.chapterNewVocab.map((word) => (
              <span
                key={word}
                lang="en"
                className="text-[11px] px-2 py-0.5 rounded-full border font-medium"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary)'
                }}
              >
                {word}
              </span>
            ))}
          </div>
        )}

        {data.chapterRecycleVocab && data.chapterRecycleVocab.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted">
              本章自然复现词 ({data.chapterRecycleVocab.length})：
            </span>
            {data.chapterRecycleVocab.map((word) => (
              <span
                key={word}
                lang="en"
                className="text-[11px] px-2 py-0.5 rounded-full border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)'
                }}
              >
                {word}
              </span>
            ))}
          </div>
        )}

        {data.targetReviewPhrases.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted">已织入待复习词组：</span>
            {data.targetReviewPhrases.map((phrase) => (
              <span
                key={phrase}
                className="text-[11px] px-2 py-0.5 rounded-full border"
                style={{
                  backgroundColor: 'var(--phrase-bg)',
                  borderColor: 'var(--phrase-border)',
                  color: 'var(--text-primary)'
                }}
              >
                {phrase}
              </span>
            ))}
          </div>
        )}
      </div>

      <PromptStepOne prompt={data.prompt} />

      <ResponseStepTwo
        rawResponse={rawResponse}
        onChange={setRawResponse}
        onSubmit={handleImport}
        submitLabel={isOutlineTask ? '解析并保存总控大纲' : '解析并入库阅读'}
        submittingLabel={isOutlineTask ? '正在解析并保存大纲...' : '正在解析并入库...'}
        importStatus={importStatus}
      />
    </div>
  );
}

export function WebAiBridgeModal({ target, onClose }: WebAiBridgeModalProps) {
  const [isImporting, setIsImporting] = useState(false);

  const handleImportingChange = useCallback((importing: boolean) => {
    setIsImporting(importing);
  }, []);

  useEffect(() => {
    if (!target) {
      setIsImporting(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isImporting) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, isImporting, onClose]);

  if (!target) return null;

  const modalTitle =
    target.type === 'chapter_preprocess'
      ? '网页 AI 协作 · 免 Key 章节预处理'
      : STUDIO_KIND_LABELS[target.task.kind];

  const targetKey =
    target.type === 'chapter_preprocess'
      ? `chapter:${target.bookId}:${target.chapterIndex}:${target.initialMode ?? 'standard'}`
      : `studio:${JSON.stringify(target.task)}`;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5"
      onClick={() => {
        if (!isImporting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="web-ai-bridge-title"
        className="surface-card rounded-3xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 sm:px-6 py-4 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
            >
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id="web-ai-bridge-title" className="text-sm sm:text-base font-bold m-0 truncate">{modalTitle}</h3>
              <p className="text-[11px] text-muted m-0 truncate">
                复制提示词到任意网页端 AI 对话，粘贴回复即可零 API 成本入库
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isImporting}
            onClick={onClose}
            aria-label="关闭窗口"
            className="p-1.5 rounded-lg text-muted hover:text-primary cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 sm:p-6 overflow-y-auto flex-1">
          {target.type === 'chapter_preprocess' ? (
            <ChapterPreprocessBody
              key={targetKey}
              target={target}
              onClose={onClose}
              onImportingChange={handleImportingChange}
            />
          ) : (
            <StudioTaskBody
              key={targetKey}
              target={target}
              onImportingChange={handleImportingChange}
            />
          )}
        </div>
      </div>
    </div>
  );
}
