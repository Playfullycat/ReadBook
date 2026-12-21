import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AI_PROVIDER_PRESETS,
  AI_REASONING_EFFORT_OPTIONS,
  DEFAULT_READER_SETTINGS,
  DEFAULT_VOCAB_PROFILE,
  type AiReasoningEffort,
  type AiTestResult,
  type CefrLevel,
  type ChunkDelimiterStyle,
  type ReaderSettings,
  type ReaderTheme,
  type VocabProfile
} from '@readbook/shared';
import {
  Brain,
  Cpu,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  GraduationCap,
  ShieldCheck,
  Server,
  Sparkles,
  Trash2,
  Zap
} from 'lucide-react';
import { api } from '../lib/api';
import { useThemeStore } from '../store/theme';
import { AiModelPicker } from '../components/AiModelPicker';
import { TtsSettingsSection } from '../components/TtsSettingsSection';
import { SettingsInstallCard } from '../components/InstallAppControl';

const CEFR_PRESETS: Array<{ level: CefrLevel; label: string; exam: string; words: number }> = [
  { level: 'A2', label: 'A2 基础', exam: '初中 / 约 2000 词', words: 2000 },
  { level: 'B1', label: 'B1 进阶', exam: '四级 CET-4 / 约 4500 词', words: 4500 },
  { level: 'B2', label: 'B2 中高级', exam: '六级 / 雅思 6.5 / 约 6500 词', words: 6500 },
  { level: 'C1', label: 'C1 高级', exam: '雅思 7.5+ / 托福 / 约 9000 词', words: 9000 },
  { level: 'C2', label: 'C2 精通', exam: 'GRE / 原版精读 / 12000+ 词', words: 12000 }
];

const DELIMITER_STYLES: Array<{ id: ChunkDelimiterStyle; label: string; sample: string }> = [
  { id: 'slash', label: '斜杠 /', sample: 'A / B' },
  { id: 'pipe', label: '竖线 |', sample: 'A | B' },
  { id: 'gap', label: '宽间距', sample: 'A    B' },
  { id: 'card', label: '意群微块', sample: '[A] [B]' }
];

const PREVIEW_CHUNKS = [
  {
    parts: [
      { text: 'The ', isPhrase: false },
      { text: 'meeting group', isPhrase: true }
    ],
    gloss: '这个会议小组'
  },
  {
    parts: [
      { text: 'decided to ', isPhrase: false },
      { text: 'move forward', isPhrase: true }
    ],
    gloss: '决定继续推进'
  },
  {
    parts: [{ text: 'with the new proposal', isPhrase: false }],
    gloss: '这项新方案'
  },
  {
    parts: [{ text: 'before the deadline.', isPhrase: false }],
    gloss: '在截止日期前。'
  }
];

export function SettingsPage() {
  const queryClient = useQueryClient();
  const { setTheme } = useThemeStore();

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: api.getSettings
  });

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: api.getHealth
  });

  // AI Form State
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [fastModel, setFastModel] = useState('deepseek-chat');
  const [strongModel, setStrongModel] = useState('deepseek-chat');
  const [fastReasoningEffort, setFastReasoningEffort] = useState<AiReasoningEffort>('auto');
  const [strongReasoningEffort, setStrongReasoningEffort] = useState<AiReasoningEffort>('auto');
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelsFetchNote, setModelsFetchNote] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [timeoutMs, setTimeoutMs] = useState(90000);
  const [concurrency, setConcurrency] = useState(3);
  const [aiSaveMsg, setAiSaveMsg] = useState<string | null>(null);
  const [aiErrorMsg, setAiErrorMsg] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<AiTestResult | null>(null);
  const [testingTarget, setTestingTarget] = useState<'fast' | 'strong' | null>(null);

  // Reader Preferences State
  const [reader, setReader] = useState<ReaderSettings>(DEFAULT_READER_SETTINGS);
  const [readerSaved, setReaderSaved] = useState(false);

  // Vocab Profile State
  const [vocab, setVocab] = useState<VocabProfile>(DEFAULT_VOCAB_PROFILE);
  const [vocabSaved, setVocabSaved] = useState(false);

  // Security Password State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [securityMsg, setSecurityMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const syncedAiRef = useRef('');
  const syncedReaderRef = useRef('');
  const syncedVocabRef = useRef('');

  useEffect(() => {
    if (!settingsQuery.data) return;
    const s = settingsQuery.data;

    const aiFp = JSON.stringify(s.ai);
    if (aiFp !== syncedAiRef.current) {
      syncedAiRef.current = aiFp;
      setBaseUrl(s.ai.baseUrl);
      setFastModel(s.ai.fastModel);
      setStrongModel(s.ai.strongModel);
      setFastReasoningEffort(s.ai.fastReasoningEffort ?? 'auto');
      setStrongReasoningEffort(s.ai.strongReasoningEffort ?? 'auto');
      setTimeoutMs(s.ai.timeoutMs);
      setConcurrency(s.ai.concurrency);
    }

    const readerFp = JSON.stringify(s.reader);
    if (readerFp !== syncedReaderRef.current) {
      syncedReaderRef.current = readerFp;
      setReader(s.reader);
      setTheme(s.reader.theme);
    }

    const vocabFp = JSON.stringify(s.vocabProfile);
    if (vocabFp !== syncedVocabRef.current) {
      syncedVocabRef.current = vocabFp;
      setVocab(s.vocabProfile);
    }
  }, [settingsQuery.data, setTheme]);

  const saveAiMutation = useMutation({
    mutationFn: api.updateAiSettings,
    onSuccess: (updated) => {
      queryClient.setQueryData(['settings'], updated);
      setApiKeyInput('');
      setAiErrorMsg(null);
      setAiSaveMsg('AI 接口配置已安全加密保存');
      setTimeout(() => setAiSaveMsg(null), 3500);
    },
    onError: (err) => {
      setAiSaveMsg(null);
      setAiErrorMsg(err instanceof Error ? err.message : '保存失败');
    }
  });

  const saveReaderMutation = useMutation({
    mutationFn: api.updateReaderSettings,
    onSuccess: (updated) => {
      setTheme(updated.theme);
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      setReaderSaved(true);
      setTimeout(() => setReaderSaved(false), 2500);
    }
  });

  const saveVocabMutation = useMutation({
    mutationFn: api.updateVocabProfile,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      setVocabSaved(true);
      setTimeout(() => setVocabSaved(false), 2500);
    }
  });

  const passwordMutation = useMutation({
    mutationFn: api.updatePassword,
    onSuccess: (updated) => {
      queryClient.setQueryData(['settings'], updated);
      queryClient.invalidateQueries({ queryKey: ['auth-status'] });
      setCurrentPassword('');
      setNewPassword('');
      setSecurityMsg({
        type: 'ok',
        text: updated.security.passwordEnabled ? '访问密码已更新并启用' : '访问密码已关闭'
      });
    },
    onError: (err) => {
      setSecurityMsg({
        type: 'err',
        text: err instanceof Error ? err.message : '密码操作失败'
      });
    }
  });

  const handleSaveAi = (e: React.FormEvent) => {
    e.preventDefault();
    setAiErrorMsg(null);
    saveAiMutation.mutate({
      baseUrl,
      apiKey: apiKeyInput.trim() || undefined,
      fastModel,
      strongModel,
      fastReasoningEffort,
      strongReasoningEffort,
      timeoutMs,
      concurrency
    });
  };

  const handleClearKey = () => {
    saveAiMutation.mutate({
      baseUrl,
      clearApiKey: true,
      fastModel,
      strongModel,
      fastReasoningEffort,
      strongReasoningEffort,
      timeoutMs,
      concurrency
    });
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setModelsFetchNote(null);
    try {
      const result = await api.fetchAiModels({
        baseUrl: baseUrl.trim() || undefined,
        apiKey: apiKeyInput.trim() || undefined
      });
      if (result.ok) {
        setRemoteModels(result.models);
        setModelsFetchNote({
          ok: true,
          text:
            result.models.length > 0
              ? `已从接口拉取 ${result.models.length} 个可用模型（${result.latencyMs}ms），点击模型输入框即可选择`
              : `接口返回了 0 个模型（${result.latencyMs}ms），可继续使用内置推荐列表或手填模型 ID`
        });
      } else {
        setModelsFetchNote({
          ok: false,
          text: result.error || '拉取模型列表失败'
        });
      }
    } catch (err) {
      setModelsFetchNote({
        ok: false,
        text: err instanceof Error ? err.message : '拉取模型列表异常'
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestAi = async (target: 'fast' | 'strong') => {
    setTestingTarget(target);
    setTestResult(null);
    try {
      const result = await api.testAiConnection({
        baseUrl,
        apiKey: apiKeyInput.trim() || undefined,
        model: target === 'fast' ? fastModel : strongModel,
        reasoningEffort: target === 'fast' ? fastReasoningEffort : strongReasoningEffort,
        target
      });
      setTestResult(result);
    } catch (err) {
      setTestResult({
        ok: false,
        model: target === 'fast' ? fastModel : strongModel,
        latencyMs: 0,
        error: err instanceof Error ? err.message : '网络连接异常'
      });
    } finally {
      setTestingTarget(null);
    }
  };

  const handleThemeChange = (nextTheme: ReaderTheme) => {
    setReader((prev) => ({ ...prev, theme: nextTheme }));
    setTheme(nextTheme);
  };

  if (settingsQuery.isLoading) {
    return (
      <div className="flex items-center gap-2.5 text-secondary py-12">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span>正在加载系统配置...</span>
      </div>
    );
  }

  const aiPublic = settingsQuery.data?.ai;
  const security = settingsQuery.data?.security;

  const fontClass =
    reader.fontFamily === 'serif'
      ? 'font-reading-serif'
      : reader.fontFamily === 'mono'
        ? 'font-reading-mono'
        : 'font-reading-sans';

  return (
    <div className="space-y-7 pb-12">
      {/* Page Header */}
      <header className="space-y-1.5">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">系统设置</h1>
        <p className="text-sm text-secondary">
          配置 OpenAI 兼容 AI 模型、语音朗读 (TTS) 多音色与接口、意群阅读视觉风格、词汇量画像及自托管访问安全。
        </p>
      </header>

      {/* Section 1: AI Provider Settings */}
      <section className="surface-card rounded-2xl p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
            >
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold">AI 接口与双模型策略</h2>
              <p className="text-xs text-muted">
                支持所有 OpenAI 兼容接口（API Key 经 AES-256-GCM 加密落盘 SQLite，绝不明文返回）
              </p>
            </div>
          </div>
        </div>

        {/* Provider Quick Presets */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-secondary">快捷预设填充</div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            {AI_PROVIDER_PRESETS.map((preset) => {
              const isSelected = baseUrl.trim() === preset.baseUrl;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setBaseUrl(preset.baseUrl);
                    setFastModel(preset.fastModel);
                    setStrongModel(preset.strongModel);
                    setRemoteModels([]);
                    setModelsFetchNote(null);
                  }}
                  className="text-left rounded-xl p-3 border transition-colors duration-150 cursor-pointer"
                  style={{
                    borderColor: isSelected ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                  }}
                >
                  <div className="text-sm font-semibold">{preset.label}</div>
                  <div className="text-[11px] text-muted mt-1 line-clamp-2">{preset.description}</div>
                </button>
              );
            })}
          </div>
        </div>

        <form onSubmit={handleSaveAi} className="space-y-4">
          <div className="grid md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="ai-base-url" className="block text-xs font-medium text-secondary">
                API Base URL
              </label>
              <input
                id="ai-base-url"
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                className="input-editorial"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="ai-api-key" className="block text-xs font-medium text-secondary">
                  API Key
                </label>
                {aiPublic?.hasApiKey && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium" style={{ color: 'var(--accent-primary)' }}>
                    <KeyRound className="w-3 h-3" />
                    <span>已保存：{aiPublic.apiKeyMasked}</span>
                    <button
                      type="button"
                      onClick={handleClearKey}
                      title="清除已保存的 API Key"
                      className="text-muted hover:text-red-600 cursor-pointer ml-1"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                )}
              </div>
              <input
                id="ai-api-key"
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={
                  aiPublic?.hasApiKey
                    ? '留空则保持当前已加密密钥，或输入新密钥覆盖'
                    : '输入 sk-...（本地 Ollama 可留空）'
                }
                className="input-editorial"
              />
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-secondary">
                双模型与思考强度（支持内置列表选择、接口拉取或自由输入自定义 ID）
              </span>
              <button
                type="button"
                disabled={fetchingModels || !baseUrl.trim()}
                onClick={handleFetchModels}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer hover:bg-[var(--bg-canvas)] disabled:opacity-50"
                style={{
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)'
                }}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${fetchingModels ? 'animate-spin' : ''}`} />
                <span>{fetchingModels ? '拉取中...' : '从接口拉取模型列表'}</span>
              </button>
            </div>

            {modelsFetchNote && (
              <div
                className={`text-xs rounded-lg px-3 py-2 border ${
                  modelsFetchNote.ok
                    ? 'border-teal-600/25 bg-teal-600/8 text-teal-800 dark:text-teal-300'
                    : 'border-red-500/25 bg-red-500/8 text-red-700 dark:text-red-300'
                }`}
              >
                {modelsFetchNote.text}
              </div>
            )}

            <div className="grid md:grid-cols-2 gap-4">
              <div
                className="rounded-xl p-3.5 border space-y-3"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)'
                }}
              >
                <div className="space-y-1.5">
                  <label htmlFor="ai-fast-model" className="block text-xs font-semibold text-secondary">
                    快速 / 经济模型（批量预处理、意群切分与日常词组识别）
                  </label>
                  <AiModelPicker
                    id="ai-fast-model"
                    tier="fast"
                    value={fastModel}
                    onChange={setFastModel}
                    baseUrl={baseUrl}
                    remoteModels={remoteModels}
                    placeholder="gpt-6.1-terra / deepseek-chat"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="ai-fast-reasoning"
                    className="flex items-center gap-1.5 text-xs font-medium text-secondary"
                  >
                    <Brain className="w-3.5 h-3.5 text-muted" />
                    <span>思考强度 (reasoning_effort)</span>
                  </label>
                  <select
                    id="ai-fast-reasoning"
                    value={fastReasoningEffort}
                    onChange={(e) => setFastReasoningEffort(e.target.value as AiReasoningEffort)}
                    className="input-editorial text-xs"
                  >
                    {AI_REASONING_EFFORT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <div className="text-[11px] text-muted">
                    {AI_REASONING_EFFORT_OPTIONS.find((o) => o.value === fastReasoningEffort)?.hint}
                  </div>
                </div>
              </div>

              <div
                className="rounded-xl p-3.5 border space-y-3"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'var(--bg-canvas)'
                }}
              >
                <div className="space-y-1.5">
                  <label htmlFor="ai-strong-model" className="block text-xs font-semibold text-secondary">
                    深度 / 创作模型（长难句语法精讲、AI 分级文章与连载小说）
                  </label>
                  <AiModelPicker
                    id="ai-strong-model"
                    tier="strong"
                    value={strongModel}
                    onChange={setStrongModel}
                    baseUrl={baseUrl}
                    remoteModels={remoteModels}
                    placeholder="gpt-6.3-astra / gemini-4-neon"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="ai-strong-reasoning"
                    className="flex items-center gap-1.5 text-xs font-medium text-secondary"
                  >
                    <Brain className="w-3.5 h-3.5 text-muted" />
                    <span>思考强度 (reasoning_effort)</span>
                  </label>
                  <select
                    id="ai-strong-reasoning"
                    value={strongReasoningEffort}
                    onChange={(e) => setStrongReasoningEffort(e.target.value as AiReasoningEffort)}
                    className="input-editorial text-xs"
                  >
                    {AI_REASONING_EFFORT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <div className="text-[11px] text-muted">
                    {AI_REASONING_EFFORT_OPTIONS.find((o) => o.value === strongReasoningEffort)?.hint}
                  </div>
                </div>
              </div>
            </div>
            <p className="text-[11px] text-muted">
              设为「默认（跟随模型）」时不传 reasoning_effort；若当前模型不支持所选档位会自动兼容降级并缓存，不影响正常请求。
            </p>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="ai-timeout" className="block text-xs font-medium text-secondary">
                单次请求空闲超时：{Math.round(timeoutMs / 1000)} 秒（流式创作持续输出时自动续期）
              </label>
              <input
                id="ai-timeout"
                type="range"
                min={15000}
                max={300000}
                step={5000}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
                className="w-full accent-teal-700 cursor-pointer"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="ai-concurrency" className="block text-xs font-medium text-secondary">
                后台预处理最大并发数：{concurrency} 路
              </label>
              <input
                id="ai-concurrency"
                type="range"
                min={1}
                max={8}
                step={1}
                value={concurrency}
                onChange={(e) => setConcurrency(Number(e.target.value))}
                className="w-full accent-teal-700 cursor-pointer"
              />
            </div>
          </div>

          {/* Action Row */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={saveAiMutation.isPending}
              className="btn-primary"
            >
              {saveAiMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
              <span>保存 AI 配置</span>
            </button>

            <button
              type="button"
              disabled={testingTarget !== null}
              onClick={() => handleTestAi('fast')}
              className="btn-secondary"
            >
              {testingTarget === 'fast' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Zap className="w-4 h-4" />
              )}
              <span>测试快速模型</span>
            </button>

            <button
              type="button"
              disabled={testingTarget !== null}
              onClick={() => handleTestAi('strong')}
              className="btn-secondary"
            >
              {testingTarget === 'strong' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>测试深度模型</span>
            </button>

            {aiSaveMsg && (
              <span className="text-xs font-medium" style={{ color: 'var(--accent-primary)' }}>
                {aiSaveMsg}
              </span>
            )}
            {aiErrorMsg && <span className="text-xs text-red-600">{aiErrorMsg}</span>}
          </div>

          {/* Connection Test Diagnostic */}
          {testResult && (
            <div
              className={`rounded-xl p-3.5 text-sm border flex items-start gap-3 ${
                testResult.ok
                  ? 'border-teal-600/30 bg-teal-600/10'
                  : 'border-red-500/30 bg-red-500/10'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5 text-teal-700 dark:text-teal-400" />
              ) : (
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-600" />
              )}
              <div className="space-y-1 min-w-0">
                <div className="font-semibold">
                  {testResult.ok
                    ? `连通性测试成功（${testResult.model} · ${testResult.latencyMs}ms）`
                    : `连接失败（${testResult.model} · ${testResult.latencyMs}ms）`}
                </div>
                {testResult.replyPreview && (
                  <div className="text-xs text-secondary break-words">
                    模型回复预览：{testResult.replyPreview}
                  </div>
                )}
                {testResult.error && (
                  <div className="text-xs text-red-600 break-words">{testResult.error}</div>
                )}
              </div>
            </div>
          )}
        </form>
      </section>

      {/* Section 2: TTS Voice & Custom Endpoint Settings */}
      <TtsSettingsSection
        ttsPublic={settingsQuery.data?.tts}
        aiBaseUrl={aiPublic?.baseUrl}
        aiHasApiKey={aiPublic?.hasApiKey}
      />

      {/* Section 3: Chunk Reading Visual Preferences + Live Preview */}
      <section className="surface-card rounded-2xl p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <SlidersHorizontal className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold">意群阅读默认排版</h2>
            <p className="text-xs text-muted">
              调节意群分隔符样式、字体与阅读前热身引导，即时预览 Chunk Reading 视觉效果
            </p>
          </div>
        </div>

        {/* Live Interactive Chunk Preview */}
        <div
          className="rounded-xl p-5 border space-y-3"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)'
          }}
        >
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-muted">
            <span>实时意群排版预览（橙色高亮 = 自动识别的整体词组）</span>
            <span>{reader.showChunkDelimiters ? `模式：${reader.chunkDelimiterStyle}` : '纯原文模式'}</span>
          </div>

          <div
            className={`${fontClass} leading-relaxed`}
            style={{ fontSize: `${reader.fontSize}px`, lineHeight: reader.lineHeight }}
          >
            {PREVIEW_CHUNKS.map((chunk, idx) => (
              <span key={idx} className="inline-flex flex-col align-top">
                <span className="inline-flex items-baseline flex-wrap">
                  <span
                    className={
                      reader.showChunkDelimiters && reader.chunkDelimiterStyle === 'card'
                        ? 'px-2 py-0.5 rounded-lg mr-1.5 mb-1 border'
                        : ''
                    }
                    style={
                      reader.showChunkDelimiters && reader.chunkDelimiterStyle === 'card'
                        ? {
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)'
                          }
                        : undefined
                    }
                  >
                    {chunk.parts.map((part, pIdx) =>
                      part.isPhrase ? (
                        <span
                          key={pIdx}
                          className="rounded px-1 py-0.5 border-b-2 cursor-pointer"
                          style={{
                            backgroundColor: 'var(--phrase-bg)',
                            borderColor: 'var(--phrase-border)'
                          }}
                          title="已识别词组：点击直接展示整体语境释义"
                        >
                          {part.text}
                        </span>
                      ) : (
                        <span key={pIdx}>{part.text}</span>
                      )
                    )}
                  </span>

                  {idx < PREVIEW_CHUNKS.length - 1 && (
                    <>
                      {!reader.showChunkDelimiters && <span>&nbsp;</span>}
                      {reader.showChunkDelimiters && reader.chunkDelimiterStyle === 'slash' && (
                        <span
                          className="mx-2 font-sans font-semibold select-none opacity-75"
                          style={{ color: 'var(--chunk-delim)' }}
                        >
                          /
                        </span>
                      )}
                      {reader.showChunkDelimiters && reader.chunkDelimiterStyle === 'pipe' && (
                        <span
                          className="mx-2 font-sans font-semibold select-none opacity-75"
                          style={{ color: 'var(--chunk-delim)' }}
                        >
                          |
                        </span>
                      )}
                      {reader.showChunkDelimiters && reader.chunkDelimiterStyle === 'gap' && (
                        <span className="inline-block w-6" aria-hidden="true" />
                      )}
                    </>
                  )}
                </span>
                {reader.showChunkGloss && (
                  <span className="font-sans text-xs text-muted mt-0.5 pr-3">{chunk.gloss}</span>
                )}
              </span>
            ))}
          </div>
        </div>

        {/* Reader Controls */}
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-secondary">主题外观</div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'light', label: '浅色' },
                  { id: 'sepia', label: '护眼纸质' },
                  { id: 'dark', label: '暗黑' }
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleThemeChange(item.id)}
                  className="py-2 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                  style={{
                    borderColor:
                      reader.theme === item.id ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    backgroundColor:
                      reader.theme === item.id ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    color: reader.theme === item.id ? 'var(--accent-primary)' : 'var(--text-primary)'
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-secondary">意群分隔符风格</div>
            <div className="grid grid-cols-2 gap-1.5">
              {DELIMITER_STYLES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() =>
                    setReader((prev) => ({
                      ...prev,
                      chunkDelimiterStyle: st.id,
                      showChunkDelimiters: true
                    }))
                  }
                  className="py-1.5 px-2 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                  style={{
                    borderColor:
                      reader.chunkDelimiterStyle === st.id
                        ? 'var(--accent-primary)'
                        : 'var(--border-subtle)',
                    backgroundColor:
                      reader.chunkDelimiterStyle === st.id
                        ? 'var(--accent-soft)'
                        : 'var(--bg-canvas)'
                  }}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-secondary">正文字体</div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'serif', label: '衬线' },
                  { id: 'sans', label: '无衬线' },
                  { id: 'mono', label: '等宽' }
                ] as const
              ).map((font) => (
                <button
                  key={font.id}
                  type="button"
                  onClick={() => setReader((prev) => ({ ...prev, fontFamily: font.id }))}
                  className="py-2 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
                  style={{
                    borderColor:
                      reader.fontFamily === font.id
                        ? 'var(--accent-primary)'
                        : 'var(--border-subtle)',
                    backgroundColor:
                      reader.fontFamily === font.id ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                  }}
                >
                  {font.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="reader-fontsize" className="block text-xs font-medium text-secondary">
              正文字号：{reader.fontSize}px
            </label>
            <input
              id="reader-fontsize"
              type="range"
              min={15}
              max={28}
              value={reader.fontSize}
              onChange={(e) => setReader((prev) => ({ ...prev, fontSize: Number(e.target.value) }))}
              className="w-full accent-teal-700 cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="reader-lineheight" className="block text-xs font-medium text-secondary">
              行距：{reader.lineHeight.toFixed(2)}
            </label>
            <input
              id="reader-lineheight"
              type="range"
              min={1.45}
              max={2.3}
              step={0.05}
              value={reader.lineHeight}
              onChange={(e) =>
                setReader((prev) => ({ ...prev, lineHeight: Number(e.target.value) }))
              }
              className="w-full accent-teal-700 cursor-pointer"
            />
          </div>

          <div className="space-y-2 pt-1">
            <label className="flex items-center gap-2 text-xs text-primary cursor-pointer">
              <input
                type="checkbox"
                checked={reader.showChunkDelimiters}
                onChange={(e) =>
                  setReader((prev) => ({ ...prev, showChunkDelimiters: e.target.checked }))
                }
                className="accent-teal-700 w-4 h-4 cursor-pointer"
              />
              <span>默认显示意群分隔符</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-primary cursor-pointer">
              <input
                type="checkbox"
                checked={reader.showChunkGloss}
                onChange={(e) =>
                  setReader((prev) => ({ ...prev, showChunkGloss: e.target.checked }))
                }
                className="accent-teal-700 w-4 h-4 cursor-pointer"
              />
              <span>显示意群下方顺译对照</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-primary cursor-pointer">
              <input
                type="checkbox"
                checked={reader.promptPreReadingWorkout}
                onChange={(e) =>
                  setReader((prev) => ({ ...prev, promptPreReadingWorkout: e.target.checked }))
                }
                className="accent-teal-700 w-4 h-4 cursor-pointer"
              />
              <span>阅读新文章前提醒进行几分钟意群热身</span>
            </label>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={saveReaderMutation.isPending}
            onClick={() => saveReaderMutation.mutate(reader)}
            className="btn-primary"
          >
            {saveReaderMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            <span>保存阅读偏好</span>
          </button>
          {readerSaved && (
            <span className="text-xs font-medium" style={{ color: 'var(--accent-primary)' }}>
              已保存阅读默认配置
            </span>
          )}
        </div>
      </section>

      {/* Section 3: Vocabulary Level Profile */}
      <section className="surface-card rounded-2xl p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <GraduationCap className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold">个人词汇量画像</h2>
            <p className="text-xs text-muted">
              用于 AI 自动生成难度适配的文章/连载小说，以及每日训练选材难度校准
            </p>
          </div>
        </div>

        <div className="grid sm:grid-cols-5 gap-2">
          {CEFR_PRESETS.map((preset) => {
            const active = vocab.cefrLevel === preset.level;
            return (
              <button
                key={preset.level}
                type="button"
                onClick={() =>
                  setVocab((prev) => ({
                    ...prev,
                    cefrLevel: preset.level,
                    vocabSize: preset.words
                  }))
                }
                className="rounded-xl p-3 text-left border cursor-pointer transition-colors"
                style={{
                  borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                }}
              >
                <div className="text-sm font-bold">{preset.label}</div>
                <div className="text-[11px] text-muted mt-1">{preset.exam}</div>
              </button>
            );
          })}
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="vocab-size" className="block text-xs font-medium text-secondary">
              自定义词汇量估计：{vocab.vocabSize.toLocaleString()} 词
            </label>
            <input
              id="vocab-size"
              type="range"
              min={1000}
              max={15000}
              step={250}
              value={vocab.vocabSize}
              onChange={(e) => setVocab((prev) => ({ ...prev, vocabSize: Number(e.target.value) }))}
              className="w-full accent-teal-700 cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="unknown-ratio" className="block text-xs font-medium text-secondary">
              AI 生成文章目标生词率（i+1 舒适区）：{vocab.targetUnknownRatio}%
            </label>
            <input
              id="unknown-ratio"
              type="range"
              min={1}
              max={10}
              step={0.5}
              value={vocab.targetUnknownRatio}
              onChange={(e) =>
                setVocab((prev) => ({ ...prev, targetUnknownRatio: Number(e.target.value) }))
              }
              className="w-full accent-teal-700 cursor-pointer"
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-primary cursor-pointer">
          <input
            type="checkbox"
            checked={vocab.includeReviewPhrases}
            onChange={(e) =>
              setVocab((prev) => ({ ...prev, includeReviewPhrases: e.target.checked }))
            }
            className="accent-teal-700 w-4 h-4 cursor-pointer"
          />
          <span>AI 生成文章/小说时，优先自然融入词组本中待复习的词组</span>
        </label>

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={saveVocabMutation.isPending}
            onClick={() => saveVocabMutation.mutate(vocab)}
            className="btn-primary"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>保存词汇量画像</span>
          </button>
          {vocabSaved && (
            <span className="text-xs font-medium" style={{ color: 'var(--accent-primary)' }}>
              已保存词汇量配置
            </span>
          )}
        </div>
      </section>

      {/* Desktop / Mobile PWA Installation */}
      <SettingsInstallCard />

      {/* Section 4: Security & System Diagnostics */}
      <div className="grid lg:grid-cols-2 gap-6">
        <section className="surface-card rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
            >
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold">自托管访问密码</h2>
              <p className="text-xs text-muted">
                {security?.passwordEnabled
                  ? security.managedByEnv
                    ? '当前由环境变量 AUTH_PASSWORD 接管'
                    : '已启用单用户密码保护'
                  : '当前为开放模式，公网部署建议设置访问密码'}
              </p>
            </div>
          </div>

          {!security?.managedByEnv && (
            <div className="space-y-3">
              {security?.passwordEnabled && (
                <div className="space-y-1">
                  <label htmlFor="sec-cur-pass" className="block text-xs text-secondary">
                    当前密码
                  </label>
                  <input
                    id="sec-cur-pass"
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="input-editorial"
                    placeholder="输入当前密码"
                  />
                </div>
              )}

              <div className="space-y-1">
                <label htmlFor="sec-new-pass" className="block text-xs text-secondary">
                  {security?.passwordEnabled ? '新访问密码' : '设置访问密码（至少 4 位）'}
                </label>
                <input
                  id="sec-new-pass"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="input-editorial"
                  placeholder="输入新密码..."
                />
              </div>

              <div className="flex flex-wrap gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={passwordMutation.isPending || newPassword.length < 4}
                  onClick={() => {
                    setSecurityMsg(null);
                    passwordMutation.mutate({
                      currentPassword: currentPassword || undefined,
                      newPassword
                    });
                  }}
                  className="btn-primary"
                >
                  <span>{security?.passwordEnabled ? '更新密码' : '启用密码保护'}</span>
                </button>

                {security?.passwordEnabled && (
                  <button
                    type="button"
                    disabled={passwordMutation.isPending || !currentPassword}
                    onClick={() => {
                      setSecurityMsg(null);
                      passwordMutation.mutate({
                        currentPassword,
                        newPassword: null
                      });
                    }}
                    className="btn-secondary"
                  >
                    关闭密码保护
                  </button>
                )}
              </div>

              {securityMsg && (
                <p
                  className={`text-xs ${
                    securityMsg.type === 'ok' ? 'text-teal-700 dark:text-teal-400' : 'text-red-600'
                  }`}
                >
                  {securityMsg.text}
                </p>
              )}
            </div>
          )}
        </section>

        <section className="surface-card rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
            >
              <Server className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold">服务与数据库状态</h2>
              <p className="text-xs text-muted">实时监测 SQLite 与后端服务运行健康度</p>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--bg-subtle)' }}>
              <dt className="text-xs text-muted">服务状态</dt>
              <dd className="font-semibold mt-0.5">
                {healthQuery.data?.status === 'ok' ? '运行正常' : '检查中...'}
              </dd>
            </div>
            <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--bg-subtle)' }}>
              <dt className="text-xs text-muted">SQLite 日志模式</dt>
              <dd className="font-semibold mt-0.5 uppercase">
                {healthQuery.data?.database.journalMode || '-'}
              </dd>
            </div>
            <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--bg-subtle)' }}>
              <dt className="text-xs text-muted">Schema 版本</dt>
              <dd className="font-semibold mt-0.5">
                v{healthQuery.data?.database.schemaVersion ?? '-'}
              </dd>
            </div>
            <div className="rounded-xl p-3" style={{ backgroundColor: 'var(--bg-subtle)' }}>
              <dt className="text-xs text-muted">应用版本</dt>
              <dd className="font-semibold mt-0.5">v{healthQuery.data?.version || '-'}</dd>
            </div>
          </dl>
        </section>
      </div>
    </div>
  );
}
