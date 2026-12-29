import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { BookDetail, PreprocessMode, PreprocessScope } from '@readbook/shared';
import {
  X,
  Upload,
  FileText,
  ClipboardPaste,
  Loader2,
  AlertCircle,
  Sparkles,
  Check
} from 'lucide-react';
import { api } from '../lib/api';
import { useOverlayLayer } from '../hooks/useOverlayLayer';

interface ImportBookModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (book: BookDetail) => void;
}

const PREPROCESS_OPTIONS: Array<{
  id: PreprocessMode;
  label: string;
  desc: string;
}> = [
  { id: 'none', label: '不预处理（秒导入）', desc: '阅读时按需点击分析并永久缓存' },
  { id: 'light', label: '轻量预处理（推荐）', desc: '意群切分 + 词组识别 + 顺译' },
  { id: 'standard', label: '标准预处理', desc: '含完整句译与阅读前热身素材' },
  { id: 'deep', label: '深度预处理', desc: '附加长难句语法主干精细拆解' }
];

function estimateWordCount(text: string): number {
  const matches = text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  return matches ? matches.length : 0;
}

export function ImportBookModal({ open, onClose, onImported }: ImportBookModalProps) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<'file' | 'paste'>('file');
  const [dragActive, setDragActive] = useState(false);

  // File tab state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileTitle, setFileTitle] = useState('');
  const [fileAuthor, setFileAuthor] = useState('');

  // Paste tab state
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteAuthor, setPasteAuthor] = useState('');
  const [pasteFormat, setPasteFormat] = useState<'paste' | 'md'>('paste');
  const [pasteContent, setPasteContent] = useState('');

  // Shared preprocess preference
  const [preprocessMode, setPreprocessMode] = useState<PreprocessMode>('none');
  const [preprocessScope, setPreprocessScope] = useState<PreprocessScope>('all');
  const [preprocessChapterCount, setPreprocessChapterCount] = useState(3);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileMutation = useMutation({
    mutationFn: api.importFileBook,
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['books'] });
      resetForm();
      onImported(res.book);
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : '导入文件失败');
    }
  });

  const textMutation = useMutation({
    mutationFn: api.importTextBook,
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['books'] });
      resetForm();
      onImported(res.book);
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : '导入文本失败');
    }
  });

  const isSubmitting = fileMutation.isPending || textMutation.isPending;

  useOverlayLayer(
    open,
    () => {
      if (!isSubmitting) onClose();
    },
    { lockScroll: true }
  );

  const resetForm = () => {
    setSelectedFile(null);
    setFileTitle('');
    setFileAuthor('');
    setPasteTitle('');
    setPasteAuthor('');
    setPasteContent('');
    setErrorMsg(null);
  };

  if (!open) return null;

  const handleClose = () => {
    if (!isSubmitting) onClose();
  };

  const handleSelectFile = (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    setSelectedFile(file);
    if (!fileTitle) {
      setFileTitle(file.name.replace(/\.(?:epub|txt|md|markdown)$/i, ''));
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (tab === 'file') {
      if (!selectedFile) {
        setErrorMsg('请先选择或拖入 .epub、.txt 或 .md 文件');
        return;
      }
      fileMutation.mutate({
        file: selectedFile,
        title: fileTitle.trim() || undefined,
        author: fileAuthor.trim() || undefined,
        preprocessMode,
        preprocessScope,
        preprocessChapterCount
      });
    } else {
      if (!pasteTitle.trim()) {
        setErrorMsg('请输入文章或书籍标题');
        return;
      }
      if (pasteContent.trim().length < 10) {
        setErrorMsg('正文内容至少需要 10 个字符');
        return;
      }
      textMutation.mutate({
        title: pasteTitle.trim(),
        author: pasteAuthor.trim(),
        description: '',
        content: pasteContent,
        sourceType: pasteFormat,
        preprocessMode,
        preprocessScope,
        preprocessChapterCount
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/45 backdrop-blur-[2px]"
      onClick={handleClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="导入新书或文章"
        className="surface-card rounded-2xl w-full max-w-2xl max-h-[90dvh] flex flex-col overflow-hidden shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="shrink-0 flex items-center justify-between px-5 sm:px-6 py-4 border-b"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <h2 className="text-lg font-bold">导入英语书籍或文章</h2>
            <p className="text-xs text-muted mt-0.5">
              自动完成分章、智能分句与词元索引，导入后立即可读
            </p>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleClose}
            aria-label="关闭弹窗"
            className="min-w-8 min-h-8 inline-flex items-center justify-center p-2 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          <div
            className="grid grid-cols-2 gap-1.5 p-1 rounded-xl"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            <button
              type="button"
              onClick={() => {
                setTab('file');
                setErrorMsg(null);
              }}
              className="flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-medium cursor-pointer transition-colors"
              style={
                tab === 'file'
                  ? {
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                    }
                  : { color: 'var(--text-secondary)' }
              }
            >
              <Upload className="w-4 h-4" />
              <span>上传文件（EPUB / TXT / MD）</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('paste');
                setErrorMsg(null);
              }}
              className="flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-medium cursor-pointer transition-colors"
              style={
                tab === 'paste'
                  ? {
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                    }
                  : { color: 'var(--text-secondary)' }
              }
            >
              <ClipboardPaste className="w-4 h-4" />
              <span>直接粘贴英文文本</span>
            </button>
          </div>

          {tab === 'file' ? (
            <div className="space-y-4">
              {/* Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  handleSelectFile(e.dataTransfer.files[0]);
                }}
                onClick={() => fileInputRef.current?.click()}
                className="rounded-2xl border-2 border-dashed p-7 text-center cursor-pointer transition-colors"
                style={{
                  borderColor: dragActive || selectedFile ? 'var(--accent-primary)' : 'var(--border-strong)',
                  backgroundColor: dragActive ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".epub,.txt,.md,.markdown"
                  className="hidden"
                  onChange={(e) => handleSelectFile(e.target.files?.[0])}
                />
                {selectedFile ? (
                  <div className="space-y-1.5">
                    <div
                      className="w-11 h-11 rounded-xl mx-auto flex items-center justify-center"
                      style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
                    >
                      <FileText className="w-5 h-5" />
                    </div>
                    <div className="font-semibold text-sm">{selectedFile.name}</div>
                    <div className="text-xs text-muted">
                      {(selectedFile.size / 1024).toFixed(1)} KB · 点击重新选择文件
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div
                      className="w-11 h-11 rounded-xl mx-auto flex items-center justify-center"
                      style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                    >
                      <Upload className="w-5 h-5" />
                    </div>
                    <div className="text-sm font-medium">拖拽文件到此处，或点击浏览本地文件</div>
                    <div className="text-xs text-muted">
                      支持 EPUB 电子书（自动提取封面与目录）、TXT（自动分章）及 Markdown，最大 50MB
                    </div>
                  </div>
                )}
              </div>

              <div className="grid sm:grid-cols-2 gap-3.5">
                <div className="space-y-1.5">
                  <label htmlFor="import-file-title" className="block text-xs font-medium text-secondary">
                    自定义书名（选填，EPUB 默认读取书内元数据）
                  </label>
                  <input
                    id="import-file-title"
                    type="text"
                    value={fileTitle}
                    onChange={(e) => setFileTitle(e.target.value)}
                    placeholder="留空自动识别"
                    className="input-editorial"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="import-file-author" className="block text-xs font-medium text-secondary">
                    作者（选填）
                  </label>
                  <input
                    id="import-file-author"
                    type="text"
                    value={fileAuthor}
                    onChange={(e) => setFileAuthor(e.target.value)}
                    placeholder="留空自动识别"
                    className="input-editorial"
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2 space-y-1.5">
                  <label htmlFor="paste-title" className="block text-xs font-medium text-secondary">
                    文章 / 书籍标题
                  </label>
                  <input
                    id="paste-title"
                    type="text"
                    value={pasteTitle}
                    onChange={(e) => setPasteTitle(e.target.value)}
                    placeholder="例如：The Economist - AI Productivity"
                    className="input-editorial"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="paste-author" className="block text-xs font-medium text-secondary">
                    作者 / 来源（选填）
                  </label>
                  <input
                    id="paste-author"
                    type="text"
                    value={pasteAuthor}
                    onChange={(e) => setPasteAuthor(e.target.value)}
                    placeholder="例如：The Atlantic"
                    className="input-editorial"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="paste-content" className="text-xs font-medium text-secondary">
                    英文正文内容（支持空行分段；Markdown 标题 `# ` 可自动分章）
                  </label>
                  <div className="flex items-center gap-3 text-xs text-muted">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pasteFormat === 'md'}
                        onChange={(e) => setPasteFormat(e.target.checked ? 'md' : 'paste')}
                        className="accent-teal-700 cursor-pointer"
                      />
                      <span>按 Markdown 解析章节</span>
                    </label>
                    <span>约 {estimateWordCount(pasteContent).toLocaleString()} 词</span>
                  </div>
                </div>
                <textarea
                  id="paste-content"
                  rows={8}
                  value={pasteContent}
                  onChange={(e) => setPasteContent(e.target.value)}
                  placeholder="Paste your English article or book chapter here..."
                  className="input-editorial font-reading-serif text-base leading-relaxed resize-y"
                />
              </div>
            </div>
          )}

          {/* Preprocess Mode Selector */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-secondary">
                <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                <span>AI 意群与词组预处理选项（加速阅读时秒开词组）</span>
              </div>
              <span className="text-[11px] text-muted">支持后台队列与断点续传</span>
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              {PREPROCESS_OPTIONS.map((opt) => {
                const active = preprocessMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPreprocessMode(opt.id)}
                    className="text-left rounded-xl p-3 border cursor-pointer transition-colors flex items-start gap-2.5"
                    style={{
                      borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                    }}
                  >
                    <span
                      className="w-4 h-4 rounded-full border mt-0.5 flex items-center justify-center shrink-0"
                      style={{
                        borderColor: active ? 'var(--accent-primary)' : 'var(--border-strong)',
                        backgroundColor: active ? 'var(--accent-primary)' : 'transparent',
                        color: 'var(--accent-contrast)'
                      }}
                    >
                      {active && <Check className="w-2.5 h-2.5" />}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div className="text-[11px] text-muted mt-0.5">{opt.desc}</div>
                    </div>
                  </button>
                );
              })}
            </div>

            {preprocessMode !== 'none' && (
              <div
                className="rounded-xl p-3.5 border flex flex-wrap items-center justify-between gap-3"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <div className="flex items-center gap-3 text-xs">
                  <span className="font-medium text-secondary">预处理范围：</span>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="preprocess-scope"
                      checked={preprocessScope === 'all'}
                      onChange={() => setPreprocessScope('all')}
                      className="accent-teal-700 cursor-pointer"
                    />
                    <span>全部章节</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="preprocess-scope"
                      checked={preprocessScope === 'first_n'}
                      onChange={() => setPreprocessScope('first_n')}
                      className="accent-teal-700 cursor-pointer"
                    />
                    <span>先处理前</span>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={preprocessChapterCount}
                      onChange={(e) =>
                        setPreprocessChapterCount(Math.max(1, Number(e.target.value) || 1))
                      }
                      onFocus={() => setPreprocessScope('first_n')}
                      className="w-14 px-2 py-0.5 rounded border text-center text-xs"
                      style={{
                        borderColor: 'var(--border-strong)',
                        backgroundColor: 'var(--bg-surface)'
                      }}
                    />
                    <span>章</span>
                  </label>
                </div>
                <span className="text-[11px] text-muted">导入后将立即在后台静默执行</span>
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="flex items-center gap-2 text-xs text-red-600 bg-red-500/10 border border-red-500/20 rounded-xl px-3.5 py-2.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
          </div>

          <div
            className="shrink-0 border-t px-5 py-3.5 flex items-center justify-end gap-3"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <button type="button" disabled={isSubmitting} onClick={handleClose} className="btn-secondary">
              取消
            </button>
            <button type="submit" disabled={isSubmitting} className="btn-primary">
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在解析并入库...</span>
                </>
              ) : (
                <span>确认导入书架</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
