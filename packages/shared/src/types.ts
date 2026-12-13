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

export interface AiSettingsPublic {
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  fastModel: string;
  strongModel: string;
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

export interface AiProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  fastModel: string;
  strongModel: string;
  description: string;
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    fastModel: 'deepseek-chat',
    strongModel: 'deepseek-chat',
    description: '高性价比中文解析与意群切分，非常适合全书批量预处理'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    fastModel: 'gpt-4o-mini',
    strongModel: 'gpt-4o',
    description: '稳定精准的英汉短语与长难句分析'
  },
  {
    id: 'gemini',
    label: 'Google Gemini (OpenAI 兼容)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    fastModel: 'gemini-2.5-flash',
    strongModel: 'gemini-2.5-pro',
    description: '速度快、长上下文能力强，适合长篇小说连载'
  },
  {
    id: 'ollama',
    label: 'Ollama 本地模型',
    baseUrl: 'http://localhost:11434/v1',
    fastModel: 'qwen2.5:7b',
    strongModel: 'qwen2.5:14b',
    description: '完全离线私有运行，零 API 费用'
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
