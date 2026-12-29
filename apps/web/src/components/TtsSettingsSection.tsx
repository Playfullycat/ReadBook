import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_TTS_SETTINGS,
  TTS_ACCENT_OPTIONS,
  TTS_CUSTOM_PRESETS,
  TTS_FISH_MODELS,
  TTS_OPENAI_PRESETS,
  TTS_PROVIDER_OPTIONS,
  TTS_SAMPLE_SENTENCES,
  TTS_VOICE_CATALOG,
  extractFishVoiceId,
  type FishVoiceItem,
  type TtsAccent,
  type TtsCustomMethod,
  type TtsProvider,
  type TtsResponseFormat,
  type TtsSettingsPublic,
  type TtsSubPreset,
  type TtsTestRequestInput,
  type TtsTestResult,
  type TtsVoiceOption
} from '@readbook/shared';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Code2,
  Database,
  ExternalLink,
  Fish,
  Heart,
  KeyRound,
  Laptop,
  Loader2,
  Play,
  Search,
  Server,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X
} from 'lucide-react';
import { api } from '../lib/api';
import {
  isNaturalBrowserVoice,
  ttsPlayer,
  ttsSettingsToUpdatePayload,
  useBrowserVoices,
  useTtsState,
  type TtsPlaybackState
} from '../lib/tts';

interface TtsSettingsSectionProps {
  ttsPublic?: TtsSettingsPublic;
  aiBaseUrl?: string;
  aiHasApiKey?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

const FISH_SEARCH_PRESETS = ['audiobook', 'narrator', 'british', 'american'] as const;

const PREVIEW_MAIN = '__tts_preview__';

const SETTINGS_PREVIEW_EXACT_IDS = new Set([PREVIEW_MAIN, 'fish-current']);
const SETTINGS_PREVIEW_PREFIXES = [
  'fish-sample:',
  'fish-synth:',
  'browser-voice:',
  'catalog:',
  'settings:',
  'voice:'
];

function isSettingsPreviewId(activeId: string | null): boolean {
  if (!activeId) return false;
  return (
    SETTINGS_PREVIEW_EXACT_IDS.has(activeId) ||
    SETTINGS_PREVIEW_PREFIXES.some((prefix) => activeId.startsWith(prefix))
  );
}

const PROVIDER_ICONS: Record<TtsProvider, typeof Laptop> = {
  browser: Laptop,
  fish_audio: Fish,
  openai_compatible: Server,
  custom_http: Code2
};

const VOICE_GROUP_LABELS: Record<TtsVoiceOption['group'], string> = {
  openai: 'OpenAI',
  kokoro: 'Kokoro',
  edge: 'Edge 神经',
  siliconflow: '硅基流动',
  elevenlabs: 'ElevenLabs'
};

const ACCENT_SHORT: Record<TtsAccent, string> = {
  'en-US': '美音',
  'en-GB': '英音',
  'en-AU': '澳音',
  'en-CA': '加音',
  'en-IN': '印音'
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function cleanBrowserVoiceName(name: string): string {
  return name
    .replace(/^Microsoft\s+/i, '')
    .replace(/\s+Online\s*\(Natural\)/i, '')
    .replace(/\s*-\s*English.*$/i, '')
    .trim();
}

function isActive(playback: TtsPlaybackState, id: string): boolean {
  return playback.activeId === id && playback.status !== 'idle';
}

/* -------------------------------------------------------------------------- */
/*                               Small building blocks                        */
/* -------------------------------------------------------------------------- */

function PreviewButton({
  id,
  playback,
  onClick,
  title = '试听',
  size = 'md'
}: {
  id: string;
  playback: TtsPlaybackState;
  onClick: () => void;
  title?: string;
  size?: 'sm' | 'md';
}) {
  const active = isActive(playback, id);
  const loading = active && playback.status === 'loading';
  const dim = size === 'sm' ? 'w-7 h-7' : 'w-8 h-8';
  const icon = size === 'sm' ? 'w-3 h-3' : 'w-3.5 h-3.5';
  return (
    <button
      type="button"
      title={active ? '停止' : title}
      aria-label={active ? '停止试听' : title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={`${dim} shrink-0 rounded-full flex items-center justify-center border cursor-pointer transition-colors`}
      style={{
        borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
        backgroundColor: active ? 'var(--accent-primary)' : 'var(--bg-surface)',
        color: active ? 'var(--accent-contrast)' : 'var(--text-secondary)'
      }}
    >
      {loading ? (
        <Loader2 className={`${icon} animate-spin`} />
      ) : active ? (
        <Square className={`${icon} fill-current`} />
      ) : (
        <Play className={`${icon} fill-current ml-0.5`} />
      )}
    </button>
  );
}

function SectionLabel({ children, hint }: { children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 flex-wrap">
      <div className="text-xs font-semibold text-primary">{children}</div>
      {hint && <div className="text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
  title
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="px-2.5 py-1 rounded-lg text-xs font-medium border cursor-pointer transition-colors"
      style={{
        borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
        backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
        color: active ? 'var(--accent-primary)' : 'var(--text-secondary)'
      }}
    >
      {children}
    </button>
  );
}

function SecretField({
  id,
  label,
  value,
  onChange,
  hasSaved,
  masked,
  onClear,
  placeholder,
  helper
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  hasSaved: boolean;
  masked: string;
  onClear: () => void;
  placeholder: string;
  helper?: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-xs font-medium text-secondary">
          {label}
        </label>
        {hasSaved && (
          <span
            className="inline-flex items-center gap-1.5 text-[11px] font-medium"
            style={{ color: 'var(--accent-primary)' }}
          >
            <KeyRound className="w-3 h-3" />
            <span>已加密保存 {masked}</span>
            <button
              type="button"
              onClick={onClear}
              title="清除已保存的密钥"
              aria-label="清除已保存的密钥"
              className="text-muted hover:text-red-600 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </span>
        )}
      </div>
      <input
        id={id}
        type="password"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={hasSaved ? '留空保持已保存的密钥，输入新值则覆盖' : placeholder}
        className="input-editorial"
      />
      {helper && <div className="text-[11px] text-muted">{helper}</div>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                              Fish Audio browser                            */
/* -------------------------------------------------------------------------- */

function FishVoiceBrowser({
  apiKeyInput,
  hasSavedKey,
  selectedId,
  playback,
  onSelect,
  onSynthPreview
}: {
  apiKeyInput: string;
  hasSavedKey: boolean;
  selectedId: string;
  playback: TtsPlaybackState;
  onSelect: (voice: FishVoiceItem) => void;
  onSynthPreview: (voice: FishVoiceItem) => void;
}) {
  const [tab, setTab] = useState<'discover' | 'mine'>('discover');
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const t = window.setTimeout(() => setQuery(queryInput.trim()), 450);
    return () => window.clearTimeout(t);
  }, [queryInput]);

  const keyAvailable = apiKeyInput.trim().length > 0 || hasSavedKey;

  const voicesQuery = useInfiniteQuery({
    queryKey: ['fish-voices', tab, query, apiKeyInput.trim(), hasSavedKey],
    queryFn: ({ pageParam }) =>
      api.listFishVoices({
        apiKey: apiKeyInput.trim() || undefined,
        query,
        self: tab === 'mine',
        page: pageParam,
        pageSize: 12,
        language: 'en'
      }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.items.length > 0 && last.page * last.pageSize < last.total ? last.page + 1 : undefined,
    enabled: tab === 'discover' || keyAvailable,
    retry: false,
    staleTime: 5 * 60_000
  });

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: FishVoiceItem[] = [];
    for (const page of voicesQuery.data?.pages ?? []) {
      for (const it of page.items) {
        if (!seen.has(it.id)) {
          seen.add(it.id);
          out.push(it);
        }
      }
    }
    return out;
  }, [voicesQuery.data]);

  return (
    <div
      className="rounded-xl border overflow-hidden overflow-x-hidden min-w-0 max-w-full"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
    >
      <div
        className="flex flex-wrap items-center gap-2 p-2.5 sm:p-3 border-b min-w-0 max-w-full"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div
          className="inline-flex p-0.5 rounded-lg border text-xs font-medium shrink-0"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
        >
          {(
            [
              { id: 'discover', label: '发现英语音色' },
              { id: 'mine', label: '我的音色' }
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className="px-3 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap"
              style={
                tab === t.id
                  ? {
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--accent-primary)',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                    }
                  : { color: 'var(--text-secondary)' }
              }
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="relative flex-1 min-w-[160px] w-full sm:w-auto">
          <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            placeholder={tab === 'mine' ? '搜索我的音色...' : '搜索音色，如 narrator / british / female'}
            className="input-editorial text-xs w-full min-w-0"
            style={{ paddingLeft: '2rem', paddingTop: '0.4rem', paddingBottom: '0.4rem' }}
          />
        </div>

        {tab === 'discover' && (
          <div className="flex flex-wrap items-center gap-1.5 w-full min-w-0">
            <span className="text-[11px] text-muted shrink-0">推荐筛选：</span>
            {FISH_SEARCH_PRESETS.map((preset) => {
              const active = queryInput.trim().toLowerCase() === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    const next = active ? '' : preset;
                    setQueryInput(next);
                    setQuery(next);
                  }}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium border cursor-pointer transition-colors"
                  style={{
                    borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                    color: active ? 'var(--accent-primary)' : 'var(--text-secondary)'
                  }}
                >
                  {preset}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="p-2.5 sm:p-3 max-h-[380px] overflow-y-auto overflow-x-hidden min-w-0 max-w-full">
        {tab === 'mine' && !keyAvailable ? (
          <div className="text-xs text-muted text-center py-8">
            填写 Fish Audio API Key 后即可查看你自己克隆 / 收藏的音色
          </div>
        ) : voicesQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 text-xs text-secondary py-10">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>正在加载音色库...</span>
          </div>
        ) : voicesQuery.isError ? (
          <div className="text-xs text-red-600 bg-red-500/10 border border-red-500/20 rounded-lg p-3 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="min-w-0 break-words">
              {voicesQuery.error instanceof Error ? voicesQuery.error.message : '加载失败'}
              {!keyAvailable && '（可先填写 API Key 再试）'}
            </span>
          </div>
        ) : items.length === 0 ? (
          <div className="text-xs text-muted text-center py-8">
            {tab === 'mine' ? '你还没有自己的音色，可以在 fish.audio 上克隆或收藏' : '没有找到匹配的音色，换个关键词试试'}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0 max-w-full">
            {items.map((v) => {
              const selected = v.id === selectedId;
              const sampleId = `fish-sample:${v.id}`;
              const synthId = `fish-synth:${v.id}`;
              return (
                <div
                  key={v.id}
                  className="flex items-center gap-2 rounded-xl p-2 sm:p-2.5 border transition-colors min-w-0 max-w-full overflow-hidden"
                  style={{
                    borderColor: selected ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-surface)'
                  }}
                >
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onSelect(v)}
                    className="flex-1 min-w-0 flex items-center gap-2.5 text-left cursor-pointer bg-transparent border-0 p-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                  >
                    <div
                      className="w-10 h-10 rounded-lg shrink-0 overflow-hidden relative flex items-center justify-center text-sm font-bold"
                      style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent-primary)' }}
                    >
                      <span>{v.title.slice(0, 1).toUpperCase()}</span>
                      {v.coverUrl && (
                        <img
                          src={v.coverUrl}
                          alt=""
                          loading="lazy"
                          className="absolute inset-0 w-full h-full object-cover"
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                        />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 overflow-hidden">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-xs font-semibold truncate">{v.title}</span>
                        {selected && (
                          <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                        )}
                      </div>
                      <div className="text-[11px] text-muted truncate flex items-center gap-1.5 min-w-0 overflow-hidden">
                        {v.authorName && <span className="truncate">@{v.authorName}</span>}
                        {v.likeCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 shrink-0">
                            <Heart className="w-2.5 h-2.5" />
                            {formatCount(v.likeCount)}
                          </span>
                        )}
                        {v.tags.length > 0 && <span className="truncate">· {v.tags.slice(0, 2).join(' / ')}</span>}
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    {v.sampleAudioUrl ? (
                      <PreviewButton
                        id={sampleId}
                        size="sm"
                        playback={playback}
                        title="播放官方示例（免费）"
                        onClick={() => void ttsPlayer.playExternalUrl(v.sampleAudioUrl!, sampleId, v.title)}
                      />
                    ) : (
                      <PreviewButton
                        id={synthId}
                        size="sm"
                        playback={playback}
                        title="用试听例句合成（消耗少量额度）"
                        onClick={() => onSynthPreview(v)}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {voicesQuery.hasNextPage && (
          <div className="pt-3 text-center">
            <button
              type="button"
              disabled={voicesQuery.isFetchingNextPage}
              onClick={() => void voicesQuery.fetchNextPage()}
              className="btn-secondary text-xs py-1.5"
            >
              {voicesQuery.isFetchingNextPage ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
              <span>加载更多</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                Main section                                */
/* -------------------------------------------------------------------------- */

export function TtsSettingsSection({
  ttsPublic,
  aiBaseUrl,
  aiHasApiKey,
  onDirtyChange
}: TtsSettingsSectionProps) {
  const queryClient = useQueryClient();
  const playback = useTtsState();
  const browserVoices = useBrowserVoices();

  const [draft, setDraft] = useState<TtsSettingsPublic>(ttsPublic ?? DEFAULT_TTS_SETTINGS);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [fishKeyInput, setFishKeyInput] = useState('');
  const [manualFishId, setManualFishId] = useState('');
  const [showAllBrowserVoices, setShowAllBrowserVoices] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [sampleText, setSampleText] = useState(TTS_SAMPLE_SENTENCES[0]);
  const [testResult, setTestResult] = useState<TtsTestResult | null>(null);
  const [lastAudioSrc, setLastAudioSrc] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const publicFingerprint = ttsPublic ? JSON.stringify(ttsSettingsToUpdatePayload(ttsPublic)) : '';
  const lastSyncedFpRef = useRef<string>(publicFingerprint);
  const draftRef = useRef<TtsSettingsPublic>(draft);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    if (!ttsPublic) return;
    const currentDraftFp = JSON.stringify(ttsSettingsToUpdatePayload(draftRef.current));
    if (lastSyncedFpRef.current === '' || currentDraftFp === lastSyncedFpRef.current) {
      lastSyncedFpRef.current = publicFingerprint;
      setDraft(ttsPublic);
    }
  }, [ttsPublic, publicFingerprint]);

  const cacheStatsQuery = useQuery({
    queryKey: ['tts-cache'],
    queryFn: api.getTtsCacheStats
  });

  const update = (patch: Partial<TtsSettingsPublic>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setTestResult(null);
    setErrorMsg(null);
  };

  const isDirty =
    !ttsPublic ||
    JSON.stringify(ttsSettingsToUpdatePayload(draft)) !== publicFingerprint ||
    apiKeyInput.trim().length > 0 ||
    fishKeyInput.trim().length > 0;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const sample = sampleText.trim() || TTS_SAMPLE_SENTENCES[0];

  const saveMutation = useMutation({
    mutationFn: (extra: { clearApiKey?: boolean; clearFishApiKey?: boolean }) => {
      const isClear = Boolean(extra.clearApiKey || extra.clearFishApiKey);
      const base = isClear && ttsPublic ? ttsPublic : draft;
      return api.updateTtsSettings({
        ...ttsSettingsToUpdatePayload(base),
        apiKey: isClear ? undefined : apiKeyInput.trim() || undefined,
        fishApiKey: isClear ? undefined : fishKeyInput.trim() || undefined,
        clearApiKey: extra.clearApiKey,
        clearFishApiKey: extra.clearFishApiKey
      });
    },
    onSuccess: (updated, extra) => {
      const isClear = Boolean(extra.clearApiKey || extra.clearFishApiKey);
      queryClient.setQueryData(['settings'], updated);
      if (!isClear) {
        lastSyncedFpRef.current = JSON.stringify(ttsSettingsToUpdatePayload(updated.tts));
        setDraft(updated.tts);
        setApiKeyInput('');
        setFishKeyInput('');
      }
      ttsPlayer.clearClientCache();
      setErrorMsg(null);
      setSaveMsg(isClear ? '已清除保存的密钥' : '已保存，阅读器将使用新的朗读设置');
      window.setTimeout(() => setSaveMsg(null), 3500);
      queryClient.invalidateQueries({ queryKey: ['fish-voices'] });
      queryClient.invalidateQueries({ queryKey: ['tts-chapter-status'] });
    },
    onError: (err) => {
      setSaveMsg(null);
      setErrorMsg(err instanceof Error ? err.message : '保存失败');
    }
  });

  const clearCacheMutation = useMutation({
    mutationFn: api.clearTtsCache,
    onSuccess: () => {
      ttsPlayer.clearClientCache();
      queryClient.invalidateQueries({ queryKey: ['tts-cache'] });
      queryClient.invalidateQueries({ queryKey: ['tts-chapter-status'] });
    }
  });

  /* -------------------------------- Preview ------------------------------- */

  const buildTestPayload = (overrides: Partial<TtsTestRequestInput> = {}): TtsTestRequestInput => ({
    text: sample,
    provider: draft.provider,
    accent: draft.accent,
    speed: draft.speed,
    fishApiKey: fishKeyInput.trim() || undefined,
    fishModel: draft.fishModel,
    fishVoiceId: draft.fishVoiceId,
    fishLatency: draft.fishLatency,
    baseUrl: draft.baseUrl,
    apiKey: apiKeyInput.trim() || undefined,
    reuseAiCredentials: draft.reuseAiCredentials,
    model: draft.model,
    voice: draft.voice,
    responseFormat: draft.responseFormat,
    instructions: draft.instructions,
    customMethod: draft.customMethod,
    customApiKeyHeader: draft.customApiKeyHeader,
    customHeaders: draft.customHeaders,
    customBodyTemplate: draft.customBodyTemplate,
    ...overrides
  });

  useEffect(() => {
    return () => {
      if (isSettingsPreviewId(ttsPlayer.getSnapshot().activeId)) {
        ttsPlayer.stop();
      }
    };
  }, []);

  const previewRemote = async (previewId: string, overrides: Partial<TtsTestRequestInput> = {}) => {
    if (isActive(ttsPlayer.getSnapshot(), previewId)) {
      ttsPlayer.stop();
      return;
    }
    ttsPlayer.markPreviewLoading(previewId, '正在合成试听...');
    setTestResult(null);
    try {
      const res = await api.testTtsConnection(buildTestPayload(overrides));
      if (ttsPlayer.getSnapshot().activeId !== previewId) return;
      setTestResult(res);
      if (res.ok && res.audioBase64) {
        const ct = res.contentType || 'audio/mpeg';
        setLastAudioSrc(`data:${ct};base64,${res.audioBase64}`);
        await ttsPlayer.playBase64Audio(res.audioBase64, ct, previewId, draft.speed);
      } else {
        ttsPlayer.clearPreviewLoading(previewId);
      }
    } catch (err) {
      if (ttsPlayer.getSnapshot().activeId === previewId) {
        setTestResult({
          ok: false,
          provider: overrides.provider ?? draft.provider,
          latencyMs: 0,
          error: err instanceof Error ? err.message : '试听网络请求失败'
        });
      }
      ttsPlayer.clearPreviewLoading(previewId);
    }
  };

  const previewBrowser = (voiceName: string, previewId: string) => {
    void ttsPlayer.speak(
      sample,
      { ...draft, provider: 'browser', browserVoiceName: voiceName },
      { id: previewId, toggle: true }
    );
  };

  const handleMainAudition = () => {
    if (draft.provider === 'browser') {
      previewBrowser(draft.browserVoiceName, PREVIEW_MAIN);
      setTestResult({ ok: true, provider: 'browser', latencyMs: 0 });
    } else {
      void previewRemote(PREVIEW_MAIN);
    }
  };

  /* ---------------------------- Derived values ---------------------------- */

  const accentVoices = useMemo(() => {
    const target = draft.accent.toLowerCase();
    const matched = browserVoices.filter((v) => v.lang.replace('_', '-').toLowerCase() === target);
    return showAllBrowserVoices || matched.length === 0 ? browserVoices : matched;
  }, [browserVoices, draft.accent, showAllBrowserVoices]);

  const hasNaturalVoices = browserVoices.some(isNaturalBrowserVoice);

  const activeOpenAiPreset: TtsSubPreset | undefined = useMemo(() => {
    if (draft.reuseAiCredentials) return TTS_OPENAI_PRESETS.find((p) => p.reuseAiCredentials);
    return TTS_OPENAI_PRESETS.find(
      (p) => !p.reuseAiCredentials && p.baseUrl.replace(/\/+$/, '') === draft.baseUrl.trim().replace(/\/+$/, '')
    );
  }, [draft.reuseAiCredentials, draft.baseUrl]);

  const activeCustomPreset = TTS_CUSTOM_PRESETS.find((p) => p.baseUrl === draft.baseUrl.trim());

  const activeOpenAiPresetId = activeOpenAiPreset?.id;
  const activeCustomPresetId = activeCustomPreset?.id;
  const activePresetVoiceGroup = (
    draft.provider === 'custom_http' ? activeCustomPreset : activeOpenAiPreset
  )?.voiceGroup;
  const draftVoiceRef = useRef(draft.voice);
  const activePresetVoiceGroupRef = useRef<TtsVoiceOption['group'] | undefined>(
    activePresetVoiceGroup
  );

  useEffect(() => {
    draftVoiceRef.current = draft.voice;
    activePresetVoiceGroupRef.current = activePresetVoiceGroup;
  }, [draft.voice, activePresetVoiceGroup]);

  const [voiceGroup, setVoiceGroup] = useState<TtsVoiceOption['group']>('openai');
  useEffect(() => {
    const byVoice = TTS_VOICE_CATALOG.find((v) => v.id === draftVoiceRef.current)?.group;
    const next = byVoice ?? activePresetVoiceGroupRef.current;
    if (next) setVoiceGroup(next);
  }, [draft.provider, activeOpenAiPresetId, activeCustomPresetId]);

  const applySubPreset = (p: TtsSubPreset) => {
    update({
      baseUrl: p.baseUrl,
      reuseAiCredentials: p.reuseAiCredentials,
      model: p.model,
      voice: p.voice,
      responseFormat: p.responseFormat,
      ...(p.customMethod ? { customMethod: p.customMethod } : {}),
      ...(p.customApiKeyHeader !== undefined ? { customApiKeyHeader: p.customApiKeyHeader } : {}),
      ...(p.customHeaders !== undefined ? { customHeaders: p.customHeaders } : {}),
      ...(p.customBodyTemplate !== undefined ? { customBodyTemplate: p.customBodyTemplate } : {})
    });
    if (p.voiceGroup) setVoiceGroup(p.voiceGroup);
  };

  const changeAccent = (accent: TtsAccent) => {
    const currentVoice = browserVoices.find((v) => v.name === draft.browserVoiceName);
    const keepVoice =
      currentVoice && currentVoice.lang.replace('_', '-').toLowerCase() === accent.toLowerCase();
    update({ accent, browserVoiceName: keepVoice ? draft.browserVoiceName : '' });
  };

  const availableVoiceGroups = (Object.keys(VOICE_GROUP_LABELS) as TtsVoiceOption['group'][]).filter(
    (g) => (draft.provider === 'custom_http' ? g === 'openai' || g === 'elevenlabs' : g !== 'elevenlabs')
  );
  const effectiveVoiceGroup = availableVoiceGroups.includes(voiceGroup)
    ? voiceGroup
    : availableVoiceGroups[0];

  const savedProvider = ttsPublic?.provider;
  const isPreviewBusy = isActive(playback, PREVIEW_MAIN);

  return (
    <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-6 min-w-0 max-w-full overflow-x-hidden">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <Volume2 className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold">朗读语音 (TTS)</h2>
            <p className="text-xs text-muted">选择朗读引擎和音色，所有改动可先试听再保存</p>
          </div>
        </div>

        <div
          className="inline-flex items-center gap-2 text-[11px] px-3 py-1.5 rounded-xl border"
          style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          title="在线引擎合成过的句子会缓存在服务器，重复朗读不再消耗额度"
        >
          <Database className="w-3.5 h-3.5 text-muted" />
          <span className="text-secondary">
            语音缓存 {cacheStatsQuery.data?.fileCount ?? 0} 条 · {formatBytes(cacheStatsQuery.data?.totalBytes ?? 0)}
          </span>
          {(cacheStatsQuery.data?.fileCount ?? 0) > 0 && (
            <button
              type="button"
              disabled={clearCacheMutation.isPending}
              onClick={() => clearCacheMutation.mutate()}
              className="text-muted hover:text-red-600 cursor-pointer underline"
            >
              清空
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2.5">
        <SectionLabel>朗读引擎</SectionLabel>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          {TTS_PROVIDER_OPTIONS.map((opt) => {
            const selected = draft.provider === opt.id;
            const isSavedActive = savedProvider === opt.id;
            const isDraftUnsaved =
              selected && savedProvider !== undefined && savedProvider !== opt.id;
            const Icon = PROVIDER_ICONS[opt.id];
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={selected}
                onClick={() => update({ provider: opt.id })}
                className="relative text-left rounded-xl p-3 sm:p-3.5 border-2 transition-colors cursor-pointer min-w-0"
                style={{
                  borderColor: isDraftUnsaved
                    ? 'var(--tone-warn)'
                    : selected
                      ? 'var(--accent-primary)'
                      : 'var(--border-subtle)',
                  backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <Icon
                    className="w-4.5 h-4.5 shrink-0"
                    style={{
                      color: isDraftUnsaved
                        ? 'var(--tone-warn)'
                        : selected
                          ? 'var(--accent-primary)'
                          : 'var(--text-secondary)'
                    }}
                  />
                  <span
                    className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                    style={{
                      backgroundColor: selected ? 'var(--bg-surface)' : 'var(--bg-subtle)',
                      color: opt.id === 'fish_audio' ? 'var(--phrase-border)' : 'var(--text-muted)'
                    }}
                  >
                    {opt.badge}
                  </span>
                </div>
                <div className="text-sm font-semibold mt-2">{opt.label}</div>
                <div className="text-[11px] text-muted mt-0.5 leading-snug">{opt.description}</div>
                {isSavedActive && (
                  <div
                    className="text-[10px] font-semibold mt-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full"
                    style={{
                      color: 'var(--accent-primary)',
                      backgroundColor: 'var(--bg-surface)'
                    }}
                  >
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                    <span>当前已启用</span>
                  </div>
                )}
                {isDraftUnsaved && (
                  <div
                    className="text-[10px] font-semibold mt-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/15"
                    style={{ color: 'var(--tone-warn)' }}
                  >
                    <span>编辑中 · 待保存</span>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div
        className="rounded-2xl border p-3.5 sm:p-4 space-y-5 min-w-0 max-w-full"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
      >
        {/* ---------------- Browser ---------------- */}
        {draft.provider === 'browser' && (
          <>
            <div className="space-y-2">
              <SectionLabel hint="切换口音会自动匹配对应音色">口音</SectionLabel>
              <div className="flex flex-wrap gap-1.5">
                {TTS_ACCENT_OPTIONS.map((opt) => (
                  <Chip
                    key={opt.id}
                    active={draft.accent === opt.id}
                    title={opt.description}
                    onClick={() => changeAccent(opt.id)}
                  >
                    {opt.shortLabel}
                  </Chip>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <SectionLabel
                hint={
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showAllBrowserVoices}
                      onChange={(e) => setShowAllBrowserVoices(e.target.checked)}
                      className="accent-teal-700 cursor-pointer"
                    />
                    显示全部英语音色（{browserVoices.length}）
                  </label>
                }
              >
                音色
              </SectionLabel>

              {browserVoices.length === 0 ? (
                <div className="text-xs text-muted rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
                  当前浏览器没有检测到英语语音。建议使用 Microsoft Edge 或 Chrome，或改用 Fish Audio 在线引擎。
                </div>
              ) : (
                <div
                  className="rounded-xl border divide-y max-h-[300px] overflow-y-auto"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
                >
                  {[{ name: '', lang: draft.accent, natural: true, auto: true }, ...accentVoices.map((v) => ({
                    name: v.name,
                    lang: v.lang,
                    natural: isNaturalBrowserVoice(v),
                    auto: false
                  }))].map((v) => {
                    const selected = draft.browserVoiceName === v.name;
                    const previewId = `browser-voice:${v.name || 'auto'}`;
                    return (
                      <div
                        key={v.name || '__auto__'}
                        className="flex items-center gap-2 px-3 py-2 transition-colors min-w-0"
                        style={{
                          borderColor: 'var(--border-subtle)',
                          backgroundColor: selected ? 'var(--accent-soft)' : undefined
                        }}
                      >
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => update({ browserVoiceName: v.name })}
                          className="flex-1 min-w-0 flex items-center gap-2.5 text-left cursor-pointer bg-transparent border-0 p-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                        >
                          <span
                            className="w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center"
                            style={{ borderColor: selected ? 'var(--accent-primary)' : 'var(--border-strong)' }}
                          >
                            {selected && (
                              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--accent-primary)' }} />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium truncate">
                              {v.auto ? `自动选择最佳音色（${ACCENT_SHORT[draft.accent]}）` : cleanBrowserVoiceName(v.name)}
                            </div>
                            {!v.auto && <div className="text-[10px] text-muted truncate">{v.name}</div>}
                          </div>
                          {!v.auto && (
                            <span className="text-[10px] text-muted shrink-0 hidden min-[420px]:inline">{v.lang}</span>
                          )}
                          {!v.auto && v.natural && (
                            <span
                              className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0"
                              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
                            >
                              自然
                            </span>
                          )}
                        </button>
                        <PreviewButton
                          id={previewId}
                          size="sm"
                          playback={playback}
                          onClick={() => previewBrowser(v.name, previewId)}
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {browserVoices.length > 0 && !hasNaturalVoices && (
                <div className="rounded-xl border p-3.5 surface-subtle text-[11px] leading-relaxed text-secondary flex items-start gap-2">
                  <Sparkles className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--tone-warn)' }} />
                  <span>
                    当前浏览器只有机械感较强的系统语音。用 Microsoft Edge 打开可获得 Aria / Jenny 等免费「自然」音色，或改用 Fish Audio。
                  </span>
                </div>
              )}
            </div>

            <div className="space-y-1.5 max-w-sm">
              <label htmlFor="tts-browser-pitch" className="block text-xs font-medium text-secondary">
                音调：{draft.browserPitch.toFixed(2)}
              </label>
              <input
                id="tts-browser-pitch"
                type="range"
                min={0.7}
                max={1.3}
                step={0.05}
                value={draft.browserPitch}
                onChange={(e) => update({ browserPitch: Number(e.target.value) })}
                className="w-full accent-teal-700 cursor-pointer"
              />
            </div>
          </>
        )}

        {/* ---------------- Fish Audio ---------------- */}
        {draft.provider === 'fish_audio' && (
          <>
            <div className="grid md:grid-cols-2 gap-4">
              <SecretField
                id="tts-fish-key"
                label="Fish Audio API Key"
                value={fishKeyInput}
                onChange={setFishKeyInput}
                hasSaved={Boolean(ttsPublic?.hasFishApiKey)}
                masked={ttsPublic?.fishApiKeyMasked ?? ''}
                onClear={() => saveMutation.mutate({ clearFishApiKey: true })}
                placeholder="粘贴 Fish Audio API Key"
                helper={
                  <a
                    href="https://fish.audio/app/api-keys/"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 underline"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    在 fish.audio 获取 API Key <ExternalLink className="w-3 h-3" />
                  </a>
                }
              />

              <div className="space-y-1.5">
                <div className="block text-xs font-medium text-secondary">模型</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {TTS_FISH_MODELS.map((m) => {
                    const selected = draft.fishModel === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        title={m.description}
                        onClick={() => update({ fishModel: m.id })}
                        className="rounded-lg px-2 py-1.5 border text-left cursor-pointer transition-colors"
                        style={{
                          borderColor: selected ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                        }}
                      >
                        <div className="text-xs font-semibold" style={{ color: selected ? 'var(--accent-primary)' : undefined }}>
                          {m.label}
                        </div>
                        <div className="text-[10px] text-muted truncate">{m.description}</div>
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1.5 pt-1">
                  <span className="text-[11px] text-muted">生成偏好：</span>
                  <Chip active={draft.fishLatency === 'balanced'} onClick={() => update({ fishLatency: 'balanced' })}>
                    速度优先
                  </Chip>
                  <Chip active={draft.fishLatency === 'normal'} onClick={() => update({ fishLatency: 'normal' })}>
                    音质优先
                  </Chip>
                </div>
              </div>
            </div>

            {/* Current voice */}
            <div className="space-y-2">
              <SectionLabel hint="点击卡片选用，▶ 试听官方示例不消耗额度">音色</SectionLabel>
              <div
                className="flex items-center gap-3 rounded-xl border p-3 min-w-0 max-w-full"
                style={{ borderColor: 'var(--accent-primary)', backgroundColor: 'var(--bg-canvas)' }}
              >
                <Fish className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold truncate">
                    当前：{draft.fishVoiceId ? draft.fishVoiceLabel || '自定义音色' : 'Fish Audio 默认音色'}
                  </div>
                  <div className="text-[10px] text-muted font-reading-mono truncate">
                    {draft.fishVoiceId || '未指定 reference_id'}
                  </div>
                </div>
                <PreviewButton
                  id="fish-current"
                  playback={playback}
                  title="用试听例句合成当前音色"
                  onClick={() => void previewRemote('fish-current')}
                />
                {draft.fishVoiceId && (
                  <button
                    type="button"
                    title="改用默认音色"
                    aria-label="改用默认音色"
                    onClick={() => update({ fishVoiceId: '', fishVoiceLabel: '' })}
                    className="p-1.5 rounded-lg text-muted hover:text-primary hover:bg-black/5 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <FishVoiceBrowser
                apiKeyInput={fishKeyInput}
                hasSavedKey={Boolean(ttsPublic?.hasFishApiKey)}
                selectedId={draft.fishVoiceId}
                playback={playback}
                onSelect={(v) => update({ fishVoiceId: v.id, fishVoiceLabel: v.title })}
                onSynthPreview={(v) => void previewRemote(`fish-synth:${v.id}`, { fishVoiceId: v.id })}
              />

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={manualFishId}
                  onChange={(e) => setManualFishId(e.target.value)}
                  placeholder="或粘贴 fish.audio 音色页链接 / 32 位音色 ID"
                  className="input-editorial text-xs min-w-0 flex-1"
                />
                <button
                  type="button"
                  disabled={!manualFishId.trim()}
                  onClick={() => {
                    const id = extractFishVoiceId(manualFishId);
                    update({ fishVoiceId: id, fishVoiceLabel: `自定义音色 ${id.slice(0, 6)}` });
                    setManualFishId('');
                  }}
                  className="btn-secondary text-xs shrink-0"
                >
                  使用
                </button>
              </div>
            </div>
          </>
        )}

        {/* ---------------- OpenAI compatible ---------------- */}
        {draft.provider === 'openai_compatible' && (
          <>
            <div className="space-y-2">
              <SectionLabel>服务商</SectionLabel>
              <div className="flex flex-wrap gap-1.5">
                {TTS_OPENAI_PRESETS.map((p) => (
                  <Chip
                    key={p.id}
                    active={activeOpenAiPreset?.id === p.id}
                    title={p.description}
                    onClick={() => applySubPreset(p)}
                  >
                    {p.label}
                  </Chip>
                ))}
              </div>
            </div>

            {draft.reuseAiCredentials ? (
              <div
                className="rounded-xl border p-3 text-xs space-y-0.5"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
              >
                <div className="font-semibold">复用上方 AI 接口配置</div>
                <div className="text-muted">
                  地址：{aiBaseUrl || '未配置'} · Key：{aiHasApiKey ? '已保存' : '未配置'}（需中转站支持 /audio/speech）
                </div>
              </div>
            ) : (
              <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="tts-base-url" className="block text-xs font-medium text-secondary">
                    接口地址（自动补全 /audio/speech）
                  </label>
                  <input
                    id="tts-base-url"
                    type="text"
                    value={draft.baseUrl}
                    onChange={(e) => update({ baseUrl: e.target.value })}
                    placeholder="https://api.openai.com/v1"
                    className="input-editorial"
                  />
                </div>
                <SecretField
                  id="tts-api-key"
                  label="API Key"
                  value={apiKeyInput}
                  onChange={setApiKeyInput}
                  hasSaved={Boolean(ttsPublic?.hasApiKey)}
                  masked={ttsPublic?.apiKeyMasked ?? ''}
                  onClear={() => saveMutation.mutate({ clearApiKey: true })}
                  placeholder="sk-...（本地自托管可留空）"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="tts-model" className="block text-xs font-medium text-secondary">
                模型
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  id="tts-model"
                  type="text"
                  value={draft.model}
                  onChange={(e) => update({ model: e.target.value })}
                  className="input-editorial max-w-xs"
                />
                {(activeOpenAiPreset?.modelChips ?? ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd']).map((m) => (
                  <Chip key={m} active={draft.model === m} onClick={() => update({ model: m })}>
                    {m}
                  </Chip>
                ))}
              </div>
            </div>
          </>
        )}

        {/* ---------------- Custom HTTP ---------------- */}
        {draft.provider === 'custom_http' && (
          <>
            <div className="space-y-2">
              <SectionLabel>模板</SectionLabel>
              <div className="flex flex-wrap gap-1.5">
                {TTS_CUSTOM_PRESETS.map((p) => (
                  <Chip
                    key={p.id}
                    active={activeCustomPreset?.id === p.id}
                    title={p.description}
                    onClick={() => applySubPreset(p)}
                  >
                    {p.label}
                  </Chip>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="tts-custom-url" className="block text-xs font-medium text-secondary">
                接口 URL
              </label>
              <div className="flex gap-2">
                <select
                  aria-label="HTTP 方法"
                  value={draft.customMethod}
                  onChange={(e) => update({ customMethod: e.target.value as TtsCustomMethod })}
                  className="input-editorial w-24 shrink-0"
                >
                  <option value="POST">POST</option>
                  <option value="GET">GET</option>
                </select>
                <input
                  id="tts-custom-url"
                  type="text"
                  value={draft.baseUrl}
                  onChange={(e) => update({ baseUrl: e.target.value })}
                  placeholder="https://example.com/tts?text={{text}}"
                  className="input-editorial"
                />
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <SecretField
                id="tts-custom-key"
                label="API Key"
                value={apiKeyInput}
                onChange={setApiKeyInput}
                hasSaved={Boolean(ttsPublic?.hasApiKey)}
                masked={ttsPublic?.apiKeyMasked ?? ''}
                onClear={() => saveMutation.mutate({ clearApiKey: true })}
                placeholder="无需鉴权可留空"
              />
              <div className="space-y-1.5">
                <label htmlFor="tts-auth-header" className="block text-xs font-medium text-secondary">
                  Key 放在哪个请求头（Authorization 会自动加 Bearer）
                </label>
                <input
                  id="tts-auth-header"
                  type="text"
                  value={draft.customApiKeyHeader}
                  onChange={(e) => update({ customApiKeyHeader: e.target.value })}
                  placeholder="Authorization / xi-api-key"
                  className="input-editorial"
                />
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="tts-custom-voice" className="block text-xs font-medium text-secondary">
                  音色 ID（{'{{voice}}'}）
                </label>
                <input
                  id="tts-custom-voice"
                  type="text"
                  value={draft.voice}
                  onChange={(e) => update({ voice: e.target.value })}
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="tts-custom-model" className="block text-xs font-medium text-secondary">
                  模型（{'{{model}}'}）
                </label>
                <input
                  id="tts-custom-model"
                  type="text"
                  value={draft.model}
                  onChange={(e) => update({ model: e.target.value })}
                  className="input-editorial"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="tts-custom-headers" className="block text-xs font-medium text-secondary">
                附加请求头 JSON（可选）
              </label>
              <input
                id="tts-custom-headers"
                type="text"
                value={draft.customHeaders}
                onChange={(e) => update({ customHeaders: e.target.value })}
                placeholder='{"Accept": "audio/mpeg"}'
                className="input-editorial font-reading-mono text-xs"
              />
            </div>

            {draft.customMethod === 'POST' && (
              <div className="space-y-1.5">
                <label htmlFor="tts-body-template" className="block text-xs font-medium text-secondary">
                  请求体模板 (JSON)
                </label>
                <textarea
                  id="tts-body-template"
                  rows={6}
                  value={draft.customBodyTemplate}
                  onChange={(e) => update({ customBodyTemplate: e.target.value })}
                  className="input-editorial min-h-[140px] font-reading-mono text-xs leading-relaxed resize-y"
                />
                <div className="text-[11px] text-muted">
                  可用占位符：{'{{text}} {{voice}} {{speed}} {{lang}} {{model}} {{format}} {{apiKey}}'}。接口需直接返回音频，或返回含 base64 音频的 JSON。
                </div>
              </div>
            )}
          </>
        )}

        {(draft.provider === 'openai_compatible' || draft.provider === 'custom_http') && (
          <div className="space-y-2">
            <SectionLabel
              hint={
                <div className="flex flex-wrap gap-1">
                  {availableVoiceGroups.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setVoiceGroup(g)}
                      className="px-2 py-0.5 rounded-md text-[11px] cursor-pointer"
                      style={{
                        backgroundColor: effectiveVoiceGroup === g ? 'var(--accent-soft)' : 'transparent',
                        color: effectiveVoiceGroup === g ? 'var(--accent-primary)' : 'var(--text-muted)'
                      }}
                    >
                      {VOICE_GROUP_LABELS[g]}
                    </button>
                  ))}
                </div>
              }
            >
              {draft.provider === 'custom_http'
                ? '常见兼容音色预设（OpenAI / ElevenLabs）'
                : '音色'}
            </SectionLabel>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 min-w-0">
              {TTS_VOICE_CATALOG.filter((v) => v.group === effectiveVoiceGroup).map((v) => {
                const selected = draft.voice === v.id;
                const previewId = `catalog:${v.id}`;
                return (
                  <div
                    key={v.id}
                    className="flex items-center gap-2 rounded-xl p-2.5 border transition-colors min-w-0"
                    style={{
                      borderColor: selected ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-canvas)'
                    }}
                  >
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => update({ voice: v.id })}
                      className="flex-1 min-w-0 text-left cursor-pointer bg-transparent border-0 p-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                    >
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="text-xs font-semibold truncate">{v.label}</span>
                        {v.accent && <span className="text-[10px] text-muted shrink-0">{ACCENT_SHORT[v.accent]}</span>}
                      </div>
                      <div className="text-[10px] text-muted truncate">{v.style}</div>
                    </button>
                    <PreviewButton
                      id={previewId}
                      size="sm"
                      playback={playback}
                      onClick={() => void previewRemote(previewId, { voice: v.id })}
                    />
                  </div>
                );
              })}
            </div>

            {draft.provider === 'openai_compatible' && (
              <input
                type="text"
                value={draft.voice}
                onChange={(e) => update({ voice: e.target.value })}
                placeholder="或手动输入任意音色 ID"
                className="input-editorial text-xs"
              />
            )}
          </div>
        )}

        {/* ---------------- Advanced (remote) ---------------- */}
        {draft.provider !== 'browser' && (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-medium text-secondary hover:text-primary cursor-pointer"
            >
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
              高级选项
            </button>

            {showAdvanced && (
              <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="tts-format" className="block text-xs font-medium text-secondary">
                    音频格式
                  </label>
                  <select
                    id="tts-format"
                    value={draft.responseFormat}
                    onChange={(e) => update({ responseFormat: e.target.value as TtsResponseFormat })}
                    className="input-editorial"
                  >
                    <option value="mp3">MP3（推荐）</option>
                    <option value="opus">Opus（体积小）</option>
                    <option value="wav">WAV</option>
                    {draft.provider !== 'fish_audio' && <option value="aac">AAC</option>}
                  </select>
                </div>

                {draft.provider !== 'fish_audio' && (
                  <div className="space-y-1.5">
                    <div className="block text-xs font-medium text-secondary">口音（{'{{lang}}'} / 风格指令）</div>
                    <div className="flex flex-wrap gap-1.5">
                      {TTS_ACCENT_OPTIONS.map((opt) => (
                        <Chip key={opt.id} active={draft.accent === opt.id} onClick={() => update({ accent: opt.id })}>
                          {opt.shortLabel}
                        </Chip>
                      ))}
                    </div>
                  </div>
                )}

                {draft.provider === 'openai_compatible' && (
                  <div className="space-y-1.5 md:col-span-2">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="tts-instructions" className="block text-xs font-medium text-secondary">
                        风格指令（仅 gpt-4o-mini-tts 等支持，tts-1 请留空）
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          update({
                            instructions:
                              TTS_ACCENT_OPTIONS.find((a) => a.id === draft.accent)?.sampleInstruction ?? ''
                          })
                        }
                        className="text-[11px] cursor-pointer underline"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        按当前口音填入
                      </button>
                    </div>
                    <input
                      id="tts-instructions"
                      type="text"
                      value={draft.instructions}
                      onChange={(e) => update({ instructions: e.target.value })}
                      placeholder="Speak in clear British English with natural phrasing."
                      className="input-editorial"
                    />
                  </div>
                )}

                <label className="flex items-center gap-2 text-xs text-primary cursor-pointer md:col-span-2">
                  <input
                    type="checkbox"
                    checked={draft.fallbackToBrowser}
                    onChange={(e) => update({ fallbackToBrowser: e.target.checked })}
                    className="accent-teal-700 w-4 h-4 cursor-pointer"
                  />
                  <span>在线引擎出错时自动改用浏览器语音，保证朗读不中断</span>
                </label>
              </div>
            )}
          </div>
        )}
      </div>

      <div
        className="rounded-xl border divide-y overflow-hidden"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-canvas)' }}
      >
        <label
          className="flex items-start gap-2.5 p-3.5 cursor-pointer transition-colors"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <input
            type="checkbox"
            checked={Boolean(draft.autoPrefetchAfterAiWrite)}
            onChange={(e) => update({ autoPrefetchAfterAiWrite: e.target.checked })}
            className="accent-teal-700 w-4 h-4 mt-0.5 shrink-0 cursor-pointer"
          />
          <div className="space-y-0.5 min-w-0">
            <div className="text-xs font-semibold text-primary flex items-center gap-2 flex-wrap">
              <span>AI 写完章节后自动预合成整章 TTS</span>
              {draft.provider === 'browser' && (
                <span className="text-[10px] font-medium text-muted">仅在线引擎生效</span>
              )}
            </div>
            <p className="text-[11px] text-secondary leading-relaxed m-0">
              在 AI 工坊生成文章、创作小说或续写新章入库后，立即按 1.0x 在后台合成整章语音，打开即可秒播；也可在创作页按单次勾选覆写。
            </p>
          </div>
        </label>

        <label
          className="flex items-start gap-2.5 p-3.5 cursor-pointer transition-colors"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <input
            type="checkbox"
            checked={Boolean(draft.autoPrefetchChapter)}
            onChange={(e) => update({ autoPrefetchChapter: e.target.checked })}
            className="accent-teal-700 w-4 h-4 mt-0.5 shrink-0 cursor-pointer"
          />
          <div className="space-y-0.5 min-w-0">
            <div className="text-xs font-semibold text-primary flex items-center gap-2 flex-wrap">
              <span>打开阅读章节时自动预合成缺失音频</span>
              {draft.provider === 'browser' && (
                <span className="text-[10px] font-medium text-muted">仅在线引擎生效</span>
              )}
            </div>
            <p className="text-[11px] text-secondary leading-relaxed m-0">
              使用在线 TTS 引擎打开任意章节时自动补齐未缓存句子（按 1.0x 统一缓存，播放时本地实时变速不重复计费；批量导入整本 EPUB 不会整本触发）。
            </p>
          </div>
        </label>
      </div>

      {/* Step 3: Speed + audition + save */}
      <div className="space-y-4">
        <div className="grid md:grid-cols-[minmax(0,240px)_1fr] gap-4 items-start">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="tts-speed" className="font-semibold text-primary">
                语速
              </label>
              <span className="font-reading-mono" style={{ color: 'var(--accent-primary)' }}>
                {draft.speed.toFixed(2)}x
              </span>
            </div>
            <input
              id="tts-speed"
              type="range"
              min={0.5}
              max={1.8}
              step={0.05}
              value={draft.speed}
              onChange={(e) => update({ speed: Number(e.target.value) })}
              className="w-full accent-teal-700 cursor-pointer"
            />
            <div className="flex justify-between gap-1">
              {[0.75, 0.9, 1.0, 1.2].map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => update({ speed: sp })}
                  className="text-[10px] px-1.5 py-0.5 rounded cursor-pointer"
                  style={{
                    backgroundColor: Math.abs(draft.speed - sp) < 0.01 ? 'var(--accent-soft)' : 'transparent',
                    color: Math.abs(draft.speed - sp) < 0.01 ? 'var(--accent-primary)' : 'var(--text-muted)'
                  }}
                >
                  {sp.toFixed(2)}x
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="tts-sample-text" className="block text-xs font-semibold text-primary">
              试听例句
            </label>
            <input
              id="tts-sample-text"
              type="text"
              value={sampleText}
              onChange={(e) => setSampleText(e.target.value)}
              className="input-editorial font-reading-serif"
            />
            <div className="flex flex-wrap gap-1">
              {TTS_SAMPLE_SENTENCES.map((s, i) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSampleText(s)}
                  className="text-[10px] px-2 py-0.5 rounded-md border cursor-pointer"
                  style={{
                    borderColor: sampleText === s ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    color: sampleText === s ? 'var(--accent-primary)' : 'var(--text-muted)'
                  }}
                >
                  例句 {i + 1}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Result */}
        {testResult && !testResult.ok && (
          <div className="rounded-xl p-3 text-xs border border-red-500/30 bg-red-500/10 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <div className="space-y-0.5 min-w-0">
              <div className="font-semibold text-red-700 dark:text-red-300">试听失败</div>
              <div className="text-red-600 break-words">{testResult.error}</div>
            </div>
          </div>
        )}
        {testResult?.ok && testResult.provider !== 'browser' && (
          <div
            className="rounded-xl p-3 border flex flex-wrap items-center gap-3"
            style={{ borderColor: 'var(--accent-primary)', backgroundColor: 'var(--accent-soft)' }}
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <div className="text-xs font-medium" style={{ color: 'var(--accent-primary)' }}>
              合成成功 · {(testResult.latencyMs / 1000).toFixed(1)}s · {formatBytes(testResult.byteLength ?? 0)}
            </div>
            {lastAudioSrc && <audio controls src={lastAudioSrc} className="h-8 flex-1 min-w-0 max-w-full w-full sm:w-auto" />}
          </div>
        )}
        {playback.error && isActive(playback, PREVIEW_MAIN) === false && playback.error.includes('拦截') && (
          <div className="text-[11px] text-[color:var(--tone-warn)]">{playback.error}</div>
        )}

        {/* Action bar */}
        <div
          className="flex flex-wrap items-center gap-3 pt-4 border-t"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <button type="button" onClick={handleMainAudition} className="btn-secondary">
            {isPreviewBusy && playback.status === 'loading' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : isPreviewBusy ? (
              <Square className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-4 h-4" />
            )}
            <span>{isPreviewBusy ? (playback.status === 'loading' ? '合成中...' : '停止') : '试听当前设置'}</span>
          </button>

          <button
            type="button"
            disabled={saveMutation.isPending || !isDirty}
            onClick={() => saveMutation.mutate({})}
            className="btn-primary"
          >
            {saveMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            <span>{isDirty ? '保存朗读设置' : '已保存'}</span>
          </button>

          {isDirty && !saveMsg && (
            <span className="text-[11px] text-[color:var(--tone-warn)]">有未保存的更改</span>
          )}
          {saveMsg && (
            <span className="text-xs font-medium" style={{ color: 'var(--accent-primary)' }}>
              {saveMsg}
            </span>
          )}
          {errorMsg && <span className="text-xs text-red-600">{errorMsg}</span>}
        </div>
      </div>
    </section>
  );
}
