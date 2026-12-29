import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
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
  Eye,
  EyeOff,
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
  Volume2,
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

const DELIMITER_PREVIEW_LABELS: Record<ChunkDelimiterStyle, string> = {
  slash: '斜杠分隔',
  pipe: '竖线分隔',
  gap: '间距留白',
  card: '胶囊色块'
};

const SETTINGS_TABS = [
  { id: 'ai', label: 'AI 模型', icon: Cpu },
  { id: 'tts', label: '朗读语音', icon: Volume2 },
  { id: 'reader', label: '阅读排版', icon: SlidersHorizontal },
  { id: 'learner', label: '词汇画像', icon: GraduationCap },
  { id: 'system', label: '安全与系统', icon: ShieldCheck }
] as const;

type SettingsTabId = (typeof SETTINGS_TABS)[number]['id'];

function parseSettingsTab(raw: string | null): SettingsTabId {
  return SETTINGS_TABS.some((t) => t.id === raw) ? (raw as SettingsTabId) : 'ai';
}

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

function aiDraftFp(fields: {
  baseUrl: string;
  fastModel: string;
  strongModel: string;
  fastReasoningEffort: AiReasoningEffort;
  strongReasoningEffort: AiReasoningEffort;
  timeoutMs: number;
  concurrency: number;
}): string {
  return JSON.stringify(fields);
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const { setTheme } = useThemeStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseSettingsTab(searchParams.get('tab'));

  const selectTab = (nextTab: SettingsTabId) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', nextTab);
    setSearchParams(next, { replace: true });
  };

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: api.getSettings
  });

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: api.getHealth
  });

  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [ttsDirty, setTtsDirty] = useState(false);
  const [syncedAiFp, setSyncedAiFp] = useState('');
  const [syncedReaderFp, setSyncedReaderFp] = useState('');
  const [syncedVocabFp, setSyncedVocabFp] = useState('');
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

  const [reader, setReader] = useState<ReaderSettings>(DEFAULT_READER_SETTINGS);
  const [readerSaved, setReaderSaved] = useState(false);
  const [readerErrorMsg, setReaderErrorMsg] = useState<string | null>(null);

  const [vocab, setVocab] = useState<VocabProfile>(DEFAULT_VOCAB_PROFILE);
  const [vocabSaved, setVocabSaved] = useState(false);
  const [vocabErrorMsg, setVocabErrorMsg] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [securityMsg, setSecurityMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const syncedAiRef = useRef('');
  const syncedReaderRef = useRef('');
  const syncedVocabRef = useRef('');
  const aiFormRef = useRef({
    baseUrl,
    fastModel,
    strongModel,
    fastReasoningEffort,
    strongReasoningEffort,
    timeoutMs,
    concurrency
  });
  aiFormRef.current = {
    baseUrl,
    fastModel,
    strongModel,
    fastReasoningEffort,
    strongReasoningEffort,
    timeoutMs,
    concurrency
  };
  const readerFormRef = useRef(reader);
  readerFormRef.current = reader;
  const vocabFormRef = useRef(vocab);
  vocabFormRef.current = vocab;

  useEffect(() => {
    if (!settingsQuery.data) return;
    const s = settingsQuery.data;

    const serverAi = {
      baseUrl: s.ai.baseUrl,
      fastModel: s.ai.fastModel,
      strongModel: s.ai.strongModel,
      fastReasoningEffort: s.ai.fastReasoningEffort ?? 'auto',
      strongReasoningEffort: s.ai.strongReasoningEffort ?? 'auto',
      timeoutMs: s.ai.timeoutMs,
      concurrency: s.ai.concurrency
    };
    const aiFp = aiDraftFp(serverAi);
    const currentAiFp = aiDraftFp(aiFormRef.current);
    if (
      syncedAiRef.current === '' ||
      (aiFp !== syncedAiRef.current && currentAiFp === syncedAiRef.current)
    ) {
      syncedAiRef.current = aiFp;
      setSyncedAiFp(aiFp);
      setBaseUrl(serverAi.baseUrl);
      setFastModel(serverAi.fastModel);
      setStrongModel(serverAi.strongModel);
      setFastReasoningEffort(serverAi.fastReasoningEffort);
      setStrongReasoningEffort(serverAi.strongReasoningEffort);
      setTimeoutMs(serverAi.timeoutMs);
      setConcurrency(serverAi.concurrency);
    }

    const readerFp = JSON.stringify(s.reader);
    const currentReaderFp = JSON.stringify(readerFormRef.current);
    if (
      syncedReaderRef.current === '' ||
      (readerFp !== syncedReaderRef.current && currentReaderFp === syncedReaderRef.current)
    ) {
      syncedReaderRef.current = readerFp;
      setSyncedReaderFp(readerFp);
      setReader(s.reader);
      setTheme(s.reader.theme);
    } else if (readerFp !== syncedReaderRef.current) {
      const prevSynced = JSON.parse(syncedReaderRef.current) as ReaderSettings;
      const themeOnlyChanged =
        s.reader.theme !== prevSynced.theme &&
        JSON.stringify({ ...prevSynced, theme: '' }) === JSON.stringify({ ...s.reader, theme: '' });
      if (themeOnlyChanged) {
        const nextReaderFp = JSON.stringify({ ...prevSynced, theme: s.reader.theme });
        syncedReaderRef.current = nextReaderFp;
        setSyncedReaderFp(nextReaderFp);
        setReader((prev) => ({ ...prev, theme: s.reader.theme }));
        setTheme(s.reader.theme);
      }
    }

    const vocabFp = JSON.stringify(s.vocabProfile);
    const currentVocabFp = JSON.stringify(vocabFormRef.current);
    if (
      syncedVocabRef.current === '' ||
      (vocabFp !== syncedVocabRef.current && currentVocabFp === syncedVocabRef.current)
    ) {
      syncedVocabRef.current = vocabFp;
      setSyncedVocabFp(vocabFp);
      setVocab(s.vocabProfile);
    }
  }, [settingsQuery.data, setTheme]);

  const saveAiMutation = useMutation({
    mutationFn: api.updateAiSettings,
    onSuccess: (updated, vars) => {
      queryClient.setQueryData(['settings'], updated);
      if (!vars.clearApiKey) {
        const nextAi = {
          baseUrl: updated.ai.baseUrl,
          fastModel: updated.ai.fastModel,
          strongModel: updated.ai.strongModel,
          fastReasoningEffort: updated.ai.fastReasoningEffort ?? 'auto',
          strongReasoningEffort: updated.ai.strongReasoningEffort ?? 'auto',
          timeoutMs: updated.ai.timeoutMs,
          concurrency: updated.ai.concurrency
        };
        const nextAiFp = aiDraftFp(nextAi);
        syncedAiRef.current = nextAiFp;
        setSyncedAiFp(nextAiFp);
        setBaseUrl(nextAi.baseUrl);
        setFastModel(nextAi.fastModel);
        setStrongModel(nextAi.strongModel);
        setFastReasoningEffort(nextAi.fastReasoningEffort);
        setStrongReasoningEffort(nextAi.strongReasoningEffort);
        setTimeoutMs(nextAi.timeoutMs);
        setConcurrency(nextAi.concurrency);
        setApiKeyInput('');
        setShowApiKey(false);
      }
      setAiErrorMsg(null);
      setAiSaveMsg(vars.clearApiKey ? '已清除保存的 API Key' : 'AI 接口配置已安全加密保存');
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
      const nextReaderFp = JSON.stringify(updated);
      syncedReaderRef.current = nextReaderFp;
      setSyncedReaderFp(nextReaderFp);
      setReader(updated);
      setTheme(updated.theme);
      setReaderErrorMsg(null);
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      setReaderSaved(true);
      setTimeout(() => setReaderSaved(false), 2500);
    },
    onError: (err) => {
      setReaderSaved(false);
      setReaderErrorMsg(err instanceof Error ? err.message : '保存阅读偏好失败');
    }
  });

  const saveVocabMutation = useMutation({
    mutationFn: api.updateVocabProfile,
    onSuccess: (updated) => {
      const nextVocabFp = JSON.stringify(updated);
      syncedVocabRef.current = nextVocabFp;
      setSyncedVocabFp(nextVocabFp);
      setVocab(updated);
      setVocabErrorMsg(null);
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      setVocabSaved(true);
      setTimeout(() => setVocabSaved(false), 2500);
    },
    onError: (err) => {
      setVocabSaved(false);
      setVocabErrorMsg(err instanceof Error ? err.message : '保存词汇量画像失败');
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
    const persisted = settingsQuery.data?.ai;
    if (!persisted) return;
    setAiErrorMsg(null);
    saveAiMutation.mutate({
      baseUrl: persisted.baseUrl,
      clearApiKey: true,
      fastModel: persisted.fastModel,
      strongModel: persisted.strongModel,
      fastReasoningEffort: persisted.fastReasoningEffort ?? 'auto',
      strongReasoningEffort: persisted.strongReasoningEffort ?? 'auto',
      timeoutMs: persisted.timeoutMs,
      concurrency: persisted.concurrency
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

  const aiDirty =
    syncedAiFp !== '' &&
    (aiDraftFp({
      baseUrl,
      fastModel,
      strongModel,
      fastReasoningEffort,
      strongReasoningEffort,
      timeoutMs,
      concurrency
    }) !== syncedAiFp ||
      apiKeyInput.trim().length > 0);
  const readerDirty = syncedReaderFp !== '' && JSON.stringify(reader) !== syncedReaderFp;
  const vocabDirty = syncedVocabFp !== '' && JSON.stringify(vocab) !== syncedVocabFp;
  const systemDirty = currentPassword.length > 0 || newPassword.length > 0;

  const tabDirty: Record<SettingsTabId, boolean> = {
    ai: aiDirty,
    tts: ttsDirty,
    reader: readerDirty,
    learner: vocabDirty,
    system: systemDirty
  };

  return (
    <div className="space-y-6 pb-12">
      <header className="space-y-1.5">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">系统设置</h1>
        <p className="text-sm text-secondary">
          配置 OpenAI 兼容 AI 模型、语音朗读 (TTS) 多音色与接口、意群阅读视觉风格、词汇量画像及自托管访问安全。
        </p>
      </header>

      <div className="overflow-x-auto no-scrollbar -mx-1 px-1">
        <div
          role="tablist"
          aria-label="设置分类"
          className="inline-flex min-w-max gap-1 p-1 rounded-2xl border"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-subtle)'
          }}
        >
          {SETTINGS_TABS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const dirty = tabDirty[item.id];
            return (
              <button
                key={item.id}
                id={`settings-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`settings-panel-${item.id}`}
                onClick={() => selectTab(item.id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--accent-primary)',
                        boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                      }
                    : { color: 'var(--text-secondary)' }
                }
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
                {dirty && (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: 'var(--tone-warn)' }}
                    title="有未保存的更改"
                    aria-label="有未保存的更改"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div
        id="settings-panel-ai"
        role="tabpanel"
        aria-labelledby="settings-tab-ai"
        className={activeTab === 'ai' ? 'block' : 'hidden'}
      >
      <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-5">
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
                      aria-label="清除已保存的 API Key"
                      className="text-muted hover:text-red-600 cursor-pointer ml-1 p-0.5 rounded"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                )}
              </div>
              <div className="relative">
                <input
                  id="ai-api-key"
                  type={showApiKey ? 'text' : 'password'}
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={
                    aiPublic?.hasApiKey
                      ? '留空则保持当前已加密密钥，或输入新密钥覆盖'
                      : '输入 sk-...（本地 Ollama 可留空）'
                  }
                  className="input-editorial pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((v) => !v)}
                  aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                  title={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-muted hover:text-primary cursor-pointer"
                >
                  {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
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
      </div>

      <div
        id="settings-panel-tts"
        role="tabpanel"
        aria-labelledby="settings-tab-tts"
        className={activeTab === 'tts' ? 'block' : 'hidden'}
      >
        <TtsSettingsSection
          ttsPublic={settingsQuery.data?.tts}
          aiBaseUrl={aiPublic?.baseUrl}
          aiHasApiKey={aiPublic?.hasApiKey}
          onDirtyChange={setTtsDirty}
        />
      </div>

      <div
        id="settings-panel-reader"
        role="tabpanel"
        aria-labelledby="settings-tab-reader"
        className={activeTab === 'reader' ? 'block' : 'hidden'}
      >
      <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-5">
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

        <div
          className="rounded-xl p-3.5 sm:p-5 border space-y-3"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)'
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-muted">
            <span>实时意群排版预览（橙色高亮 = 自动识别的整体词组）</span>
            <span>
              {reader.showChunkDelimiters
                ? `切分样式：${DELIMITER_PREVIEW_LABELS[reader.chunkDelimiterStyle]}`
                : '纯原文模式'}
            </span>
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

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={saveReaderMutation.isPending}
            onClick={() => {
              setReaderErrorMsg(null);
              saveReaderMutation.mutate(reader);
            }}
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
          {readerErrorMsg && <span className="text-xs text-red-600">{readerErrorMsg}</span>}
        </div>
      </section>
      </div>

      <div
        id="settings-panel-learner"
        role="tabpanel"
        aria-labelledby="settings-tab-learner"
        className={activeTab === 'learner' ? 'block' : 'hidden'}
      >
      <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-5">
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

        <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-2">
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

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={saveVocabMutation.isPending}
            onClick={() => {
              setVocabErrorMsg(null);
              saveVocabMutation.mutate(vocab);
            }}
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
          {vocabErrorMsg && <span className="text-xs text-red-600">{vocabErrorMsg}</span>}
        </div>
      </section>
      </div>

      <div
        id="settings-panel-system"
        role="tabpanel"
        aria-labelledby="settings-tab-system"
        className={activeTab === 'system' ? 'block space-y-6' : 'hidden'}
      >
        <SettingsInstallCard />

        <div className="grid lg:grid-cols-2 gap-6">
          <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-4">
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

        <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-4">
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
    </div>
  );
}
