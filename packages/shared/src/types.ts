import type { TtsSettingsPublic } from './tts-types.js';

export type ReaderTheme = 'light' | 'sepia' | 'dark';

export type ChunkDelimiterStyle = 'slash' | 'pipe' | 'gap' | 'card';

export type CefrLevel = 'A2' | 'B1' | 'B2' | 'C1' | 'C2';

export type PreprocessMode = 'none' | 'light' | 'standard' | 'deep';

export type BookSourceType = 'epub' | 'txt' | 'md' | 'paste' | 'ai_article' | 'ai_novel';

export type AnalysisStatus = 'none' | 'queued' | 'processing' | 'partial' | 'done' | 'failed';

export interface SentenceChunk {
  /** Inclusive start token index */
  start: number;
  /** Inclusive end token index */
  end: number;
  /** Syntactic / semantic role label (e.g. 主语, 核心动作, 时间状语) */
  role?: string;
  /** Linear Chinese gloss for chunk-by-chunk direct comprehension */
  gloss?: string;
}

export interface SentencePhrase {
  /** Inclusive start token index */
  start: number;
  /** Inclusive end token index */
  end: number;
  /** Exact surface phrase from sentence (e.g. "meeting group") */
  text: string;
  /** Base / dictionary form */
  lemma: string;
  /** Phrase category (e.g. 复合名词短语, 动词短语, 固定搭配, 习语) */
  type: string;
  /** Contextual Chinese meaning */
  meaning: string;
  /** Optional usage note */
  note?: string;
}

export interface SentenceGrammar {
  skeleton: string;
  points: string[];
}

export type AiReasoningEffort = 'auto' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface AiSettingsPublic {
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  fastModel: string;
  strongModel: string;
  fastReasoningEffort: AiReasoningEffort;
  strongReasoningEffort: AiReasoningEffort;
  timeoutMs: number;
  concurrency: number;
}

export interface ReaderSettings {
  theme: ReaderTheme;
  fontFamily: 'serif' | 'sans' | 'mono';
  fontSize: number;
  lineHeight: number;
  maxWidth: number;
  chunkDelimiterStyle: ChunkDelimiterStyle;
  showChunkDelimiters: boolean;
  showChunkGloss: boolean;
  promptPreReadingWorkout: boolean;
  speechRate: number;
}

export interface VocabProfile {
  cefrLevel: CefrLevel;
  vocabSize: number;
  targetUnknownRatio: number;
  includeReviewPhrases: boolean;
}

export interface BackupSettingsPublic {
  provider: 'none' | 'webdav' | 's3';
  scheduleEnabled: boolean;
  cronExpression: string;
  retentionCount: number;
  encryptBackups: boolean;
  hasEncryptionPassword: boolean;
  webdav: {
    url: string;
    username: string;
    hasPassword: boolean;
    remotePath: string;
  };
  s3: {
    endpoint: string;
    region: string;
    bucket: string;
    prefix: string;
    accessKeyId: string;
    hasSecretAccessKey: boolean;
    forcePathStyle: boolean;
  };
}

export interface AppSettingsPublic {
  ai: AiSettingsPublic;
  tts: TtsSettingsPublic;
  reader: ReaderSettings;
  vocabProfile: VocabProfile;
  backup: BackupSettingsPublic;
  security: {
    passwordEnabled: boolean;
    managedByEnv: boolean;
  };
}

export interface AiTestResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  replyPreview?: string;
  error?: string;
}

export interface AiModelsListResult {
  ok: boolean;
  models: string[];
  latencyMs: number;
  error?: string;
}

export interface AiReasoningEffortOption {
  value: AiReasoningEffort;
  label: string;
  hint: string;
}

export const AI_REASONING_EFFORT_OPTIONS: AiReasoningEffortOption[] = [
  { value: 'auto', label: '默认（跟随模型）', hint: '不传 reasoning_effort，兼容所有老模型与非推理模型' },
  { value: 'none', label: '关闭思考 (none)', hint: '最低延迟，适用于支持关闭思考的轻量模型' },
  { value: 'minimal', label: '极低思考 (minimal)', hint: '极少思考 token，适合大批量简单切分' },
  { value: 'low', label: '低思考 (low)', hint: '推荐用于批量预处理与日常词组分析，省时省钱' },
  { value: 'medium', label: '中等思考 (medium)', hint: '质量与耗时平衡，适合多数模型默认档位' },
  { value: 'high', label: '深度思考 (high)', hint: '推荐用于长难句语法精讲与小说剧情规划' },
  { value: 'xhigh', label: '极高思考 (xhigh)', hint: 'GPT-6.3 / Gemini 4 旗舰最高思考档位' }
];

export interface HealthResponse {
  status: 'ok' | 'degraded';
  version: string;
  uptimeSec: number;
  timestamp: string;
  database: {
    ready: boolean;
    journalMode: string;
    schemaVersion: number;
  };
}

export interface AuthStatusResponse {
  passwordEnabled: boolean;
  authenticated: boolean;
  managedByEnv: boolean;
}

export interface AiModelOption {
  id: string;
  label: string;
  tier: 'fast' | 'strong' | 'both';
  badge?: string;
  note: string;
}

export interface AiProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  fastModel: string;
  strongModel: string;
  description: string;
  models: AiModelOption[];
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    fastModel: 'gpt-6.1-terra',
    strongModel: 'gpt-6.3-astra',
    description: '支持最新 GPT-6.3 Astra / 6.2 Sol / 6.1 Terra 及 GPT-5 / o 系列',
    models: [
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', tier: 'strong', badge: '6.3 最新', note: '最新 6.3 旗舰推理 · 长难句精讲与小说连载首选' },
      { id: 'gpt-6.3-astra-fast', label: 'GPT-6.3 Astra Fast', tier: 'strong', badge: '6.3 极速', note: '6.3 旗舰优先低延迟通道' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', tier: 'both', badge: '6.2 主力', note: '均衡主力模型 · 质量与成本兼顾' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', tier: 'fast', badge: '6.1 高效', note: '高速精准 · 推荐批量预处理与词组识别' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', tier: 'fast', badge: '高性价比', note: 'GPT-6 极速低价 · 适合整本长书预处理' },
      { id: 'gpt-5.2', label: 'GPT-5.2', tier: 'strong', note: 'GPT-5 代旗舰模型' },
      { id: 'gpt-5', label: 'GPT-5', tier: 'strong', note: 'GPT-5 标准推理模型' },
      { id: 'gpt-5-mini', label: 'GPT-5 Mini', tier: 'fast', note: 'GPT-5 轻量经济版' },
      { id: 'gpt-5-nano', label: 'GPT-5 Nano', tier: 'fast', note: 'GPT-5 极速低价版' },
      { id: 'o4-mini', label: 'o4-mini', tier: 'both', note: '经典轻量推理模型' },
      { id: 'o3', label: 'o3', tier: 'strong', note: '经典深度推理模型' },
      { id: 'gpt-4.1', label: 'GPT-4.1', tier: 'strong', note: '经典非推理主力 · 响应稳定' },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini', tier: 'fast', note: '经典非推理快模型' },
      { id: 'gpt-4o', label: 'GPT-4o', tier: 'strong', note: '经典多模态主力模型' },
      { id: 'gpt-4o-mini', label: 'GPT-4o Mini', tier: 'fast', note: '经典低价快模型' }
    ]
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    fastModel: 'deepseek-chat',
    strongModel: 'deepseek-chat',
    description: '高性价比中文解析与意群切分，非常适合全书批量预处理',
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', tier: 'both', badge: '最新', note: '新一代高速主力 · 兼顾普通与思考模式' },
      { id: 'deepseek-chat', label: 'DeepSeek Chat', tier: 'fast', badge: '推荐', note: '高性价比非思考默认路由 · 批量预处理极快' },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', tier: 'strong', note: '深度链式推理 (V4 Pro) · 长难句拆解与创作' }
    ]
  },
  {
    id: 'gemini',
    label: 'Google Gemini (OpenAI 兼容)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    fastModel: 'gemini-4-hydrogen',
    strongModel: 'gemini-4-neon',
    description: '支持 Gemini 4 Carbon / Neon / Hydrogen 与 3.8 Flash，长上下文优势明显',
    models: [
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', tier: 'strong', badge: '旗舰', note: '最高深度推理 · 1M 统一上下文' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', tier: 'strong', badge: '推荐精讲', note: '强推理主力 · 长难句拆解与长篇连载' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', tier: 'both', badge: '推荐快模型', note: '高速新一代主力 · 精准低幻觉' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', tier: 'fast', note: '稳定高速多模态 · 1M 上下文' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', tier: 'fast', badge: '超低价', note: '极速最低成本 · 全书批量预处理' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', tier: 'strong', note: '经典强推理模型' },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', tier: 'fast', note: '经典高速模型' }
    ]
  },
  {
    id: 'ollama',
    label: 'Ollama 本地模型',
    baseUrl: 'http://localhost:11434/v1',
    fastModel: 'qwen3:8b',
    strongModel: 'qwen3:14b',
    description: '完全离线私有运行，零 API 费用',
    models: [
      { id: 'qwen3:8b', label: 'Qwen3 8B', tier: 'fast', badge: '推荐', note: '新一代本地双语模型 · 支持思考开关' },
      { id: 'qwen3:14b', label: 'Qwen3 14B', tier: 'strong', badge: '推荐', note: '中量级高质双语模型 · 适合本地精讲' },
      { id: 'qwen2.5:7b', label: 'Qwen2.5 7B', tier: 'fast', note: '经典轻量本地模型' },
      { id: 'qwen2.5:14b', label: 'Qwen2.5 14B', tier: 'strong', note: '经典高质本地模型' },
      { id: 'deepseek-r1:8b', label: 'DeepSeek-R1 8B', tier: 'strong', note: '本地链式推理模型' },
      { id: 'llama3.3:8b', label: 'Llama 3.3 8B', tier: 'fast', note: '英文原版语感自然' }
    ]
  }
];

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'sepia',
  fontFamily: 'serif',
  fontSize: 19,
  lineHeight: 1.85,
  maxWidth: 760,
  chunkDelimiterStyle: 'slash',
  showChunkDelimiters: true,
  showChunkGloss: false,
  promptPreReadingWorkout: true,
  speechRate: 0.95
};

export const DEFAULT_VOCAB_PROFILE: VocabProfile = {
  cefrLevel: 'B1',
  vocabSize: 4500,
  targetUnknownRatio: 4,
  includeReviewPhrases: true
};
