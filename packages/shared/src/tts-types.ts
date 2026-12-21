export type TtsProvider = 'browser' | 'fish_audio' | 'openai_compatible' | 'custom_http';

export type TtsAccent = 'en-US' | 'en-GB' | 'en-AU' | 'en-CA' | 'en-IN';

export type TtsResponseFormat = 'mp3' | 'opus' | 'wav' | 'aac';

export type TtsCustomMethod = 'POST' | 'GET';

export type TtsFishLatency = 'normal' | 'balanced';

export interface TtsSettingsPublic {
  provider: TtsProvider;
  accent: TtsAccent;
  /** Speech speed multiplier (0.5 - 2.0), shared by all engines */
  speed: number;
  browserVoiceName: string;
  browserPitch: number;
  hasFishApiKey: boolean;
  fishApiKeyMasked: string;
  fishModel: string;
  fishVoiceId: string;
  fishVoiceLabel: string;
  fishLatency: TtsFishLatency;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  reuseAiCredentials: boolean;
  model: string;
  voice: string;
  responseFormat: TtsResponseFormat;
  instructions: string;
  customMethod: TtsCustomMethod;
  customApiKeyHeader: string;
  customHeaders: string;
  customBodyTemplate: string;
  fallbackToBrowser: boolean;
  autoPrefetchChapter: boolean;
  autoPrefetchAfterAiWrite: boolean;
}

export type TtsPrefetchJobStatus = 'running' | 'done' | 'cancelled' | 'failed';

export interface TtsPrefetchJobSummary {
  id: string;
  bookId: string;
  chapterIndex: number;
  status: TtsPrefetchJobStatus;
  totalSentences: number;
  cachedAtStart: number;
  completedSentences: number;
  failedSentences: number;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChapterTtsStatusResponse {
  bookId: string;
  chapterIndex: number;
  supported: boolean;
  reason?: string;
  totalSentences: number;
  cachedSentences: number;
  missingSentences: number;
  activeJob: TtsPrefetchJobSummary | null;
}

export interface TtsTestResult {
  ok: boolean;
  provider: TtsProvider;
  latencyMs: number;
  contentType?: string;
  byteLength?: number;
  audioBase64?: string;
  error?: string;
}

export interface TtsCacheStats {
  fileCount: number;
  totalBytes: number;
}

export interface FishVoiceItem {
  id: string;
  title: string;
  description: string;
  authorName: string;
  likeCount: number;
  taskCount: number;
  tags: string[];
  languages: string[];
  coverUrl: string | null;
  sampleAudioUrl: string | null;
  sampleText: string | null;
}

export interface FishVoiceListResponse {
  total: number;
  page: number;
  pageSize: number;
  items: FishVoiceItem[];
}

export interface TtsAccentOption {
  id: TtsAccent;
  label: string;
  shortLabel: string;
  description: string;
  sampleInstruction: string;
}

export interface TtsVoiceOption {
  id: string;
  label: string;
  accent?: TtsAccent;
  gender: 'female' | 'male' | 'neutral';
  style: string;
  group: 'openai' | 'kokoro' | 'edge' | 'siliconflow' | 'elevenlabs';
}

export interface TtsProviderOption {
  id: TtsProvider;
  label: string;
  badge: string;
  description: string;
}

export interface TtsSubPreset {
  id: string;
  label: string;
  badge: string;
  description: string;
  baseUrl: string;
  reuseAiCredentials: boolean;
  model: string;
  voice: string;
  responseFormat: TtsResponseFormat;
  voiceGroup?: TtsVoiceOption['group'];
  modelChips?: string[];
  customMethod?: TtsCustomMethod;
  customApiKeyHeader?: string;
  customHeaders?: string;
  customBodyTemplate?: string;
}

export interface TtsFishModelOption {
  id: string;
  label: string;
  description: string;
}

export const TTS_PROVIDER_OPTIONS: TtsProviderOption[] = [
  {
    id: 'browser',
    label: '浏览器内置',
    badge: '免费',
    description: '系统自带语音，零配置、零延迟'
  },
  {
    id: 'fish_audio',
    label: 'Fish Audio',
    badge: '推荐',
    description: '超拟真人声，可搜索海量英语音色'
  },
  {
    id: 'openai_compatible',
    label: 'OpenAI 兼容',
    badge: '多服务商',
    description: 'OpenAI / 中转站 / 硅基流动 / Kokoro'
  },
  {
    id: 'custom_http',
    label: '自定义接口',
    badge: '高级',
    description: '任意 HTTP TTS 接口与请求模板'
  }
];

export const TTS_FISH_MODELS: TtsFishModelOption[] = [
  { id: 's2.1-pro', label: 'S2.1 Pro', description: '默认 · 质量与速度均衡' },
  { id: 's2.1-pro-free', label: 'S2.1 Pro Free', description: '免费版 · 不扣余额' },
  { id: 's3-pro', label: 'S3 Pro', description: '最新旗舰 · 情感最自然' },
  { id: 's3-pro-free', label: 'S3 Pro Free', description: '免费版 · 旗舰音质' },
  { id: 's2-pro', label: 'S2 Pro', description: '上一代 · 稳定' }
];

export const TTS_SAMPLE_SENTENCES: string[] = [
  'The meeting group decided to move forward with the new proposal.',
  'In light of the recent findings, we need to rethink our approach.',
  'She looked out of the window and wondered what tomorrow would bring.'
];

export const TTS_ACCENT_OPTIONS: TtsAccentOption[] = [
  {
    id: 'en-US',
    label: '美式发音 (US)',
    shortLabel: '美音',
    description: '标准通用美式英语，清晰自然',
    sampleInstruction:
      'Speak in clear, natural American English with well-paced semantic chunk phrasing.'
  },
  {
    id: 'en-GB',
    label: '英式发音 (UK)',
    shortLabel: '英音',
    description: '标准伦敦腔 / BBC 英式英语',
    sampleInstruction:
      'Speak in clear, articulate British English (Received Pronunciation) with natural phrasing.'
  },
  {
    id: 'en-AU',
    label: '澳式发音 (AU)',
    shortLabel: '澳音',
    description: '温和自然的澳大利亚口音',
    sampleInstruction: 'Speak in warm, natural Australian English at a clear conversational pace.'
  },
  {
    id: 'en-CA',
    label: '加式发音 (CA)',
    shortLabel: '加音',
    description: '柔和清晰的加拿大英语发音',
    sampleInstruction: 'Speak in clear, friendly Canadian English with natural intonation.'
  },
  {
    id: 'en-IN',
    label: '印式发音 (IN)',
    shortLabel: '印音',
    description: '国际职场常见英语口音训练',
    sampleInstruction: 'Speak in clear, articulate Indian English at a steady pace.'
  }
];

export const TTS_VOICE_CATALOG: TtsVoiceOption[] = [
  // OpenAI Standard Voices
  { id: 'nova', label: 'Nova', accent: 'en-US', gender: 'female', style: '温暖清晰女声 · 推荐阅读', group: 'openai' },
  { id: 'fable', label: 'Fable', accent: 'en-GB', gender: 'neutral', style: '英伦叙事感 · 小说朗读', group: 'openai' },
  { id: 'alloy', label: 'Alloy', accent: 'en-US', gender: 'neutral', style: '均衡自然中性声线', group: 'openai' },
  { id: 'onyx', label: 'Onyx', accent: 'en-US', gender: 'male', style: '沉稳磁性男声', group: 'openai' },
  { id: 'echo', label: 'Echo', accent: 'en-US', gender: 'male', style: '清亮干练男声', group: 'openai' },
  { id: 'shimmer', label: 'Shimmer', accent: 'en-US', gender: 'female', style: '柔和明亮女声', group: 'openai' },
  { id: 'coral', label: 'Coral', accent: 'en-US', gender: 'female', style: '亲切明快女声', group: 'openai' },
  { id: 'sage', label: 'Sage', accent: 'en-US', gender: 'neutral', style: '沉静知性 · 科普', group: 'openai' },
  { id: 'ash', label: 'Ash', accent: 'en-US', gender: 'male', style: '果断清晰男声', group: 'openai' },
  { id: 'ballad', label: 'Ballad', accent: 'en-GB', gender: 'neutral', style: '抒情慢叙 · 散文', group: 'openai' },
  { id: 'verse', label: 'Verse', accent: 'en-US', gender: 'neutral', style: '富有表现力 · 有声书', group: 'openai' },

  // Kokoro-FastAPI
  { id: 'af_heart', label: 'Heart', accent: 'en-US', gender: 'female', style: '高自然度美式女声', group: 'kokoro' },
  { id: 'af_bella', label: 'Bella', accent: 'en-US', gender: 'female', style: '清晰明朗美式女声', group: 'kokoro' },
  { id: 'am_michael', label: 'Michael', accent: 'en-US', gender: 'male', style: '沉稳美式男声', group: 'kokoro' },
  { id: 'bf_emma', label: 'Emma', accent: 'en-GB', gender: 'female', style: '标准英式女声', group: 'kokoro' },
  { id: 'bm_george', label: 'George', accent: 'en-GB', gender: 'male', style: '绅士英式男声', group: 'kokoro' },

  // Edge-TTS OpenAI bridge
  { id: 'en-US-AriaNeural', label: 'Aria', accent: 'en-US', gender: 'female', style: '微软自然美音女声', group: 'edge' },
  { id: 'en-US-JennyNeural', label: 'Jenny', accent: 'en-US', gender: 'female', style: '亲切清晰美音女声', group: 'edge' },
  { id: 'en-US-GuyNeural', label: 'Guy', accent: 'en-US', gender: 'male', style: '新闻播报美音男声', group: 'edge' },
  { id: 'en-GB-SoniaNeural', label: 'Sonia', accent: 'en-GB', gender: 'female', style: '典雅标准英音女声', group: 'edge' },
  { id: 'en-GB-RyanNeural', label: 'Ryan', accent: 'en-GB', gender: 'male', style: '清晰标准英音男声', group: 'edge' },
  { id: 'en-AU-NatashaNeural', label: 'Natasha', accent: 'en-AU', gender: 'female', style: '自然澳式女声', group: 'edge' },

  // SiliconFlow CosyVoice2
  { id: 'FunAudioLLM/CosyVoice2-0.5B:anna', label: 'Anna', accent: 'en-US', gender: 'female', style: '温柔清晰女声', group: 'siliconflow' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:alex', label: 'Alex', accent: 'en-US', gender: 'male', style: '沉稳标准男声', group: 'siliconflow' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:bella', label: 'Bella', accent: 'en-US', gender: 'female', style: '轻快自然女声', group: 'siliconflow' },
  { id: 'FunAudioLLM/CosyVoice2-0.5B:david', label: 'David', accent: 'en-US', gender: 'male', style: '清爽磁性男声', group: 'siliconflow' },

  // ElevenLabs
  { id: '21m00Tcm4TlvDq8ikWAM', label: 'Rachel', accent: 'en-US', gender: 'female', style: '经典有声书美式女声', group: 'elevenlabs' },
  { id: 'EXAVITQu4vr4xnSDxMaL', label: 'Sarah', accent: 'en-US', gender: 'female', style: '柔和自然女声', group: 'elevenlabs' },
  { id: 'JBFqnCBsd6RMkjVDRZzb', label: 'George', accent: 'en-GB', gender: 'male', style: '英伦磁性叙事男声', group: 'elevenlabs' },
  { id: 'pNInz6obpgDQGcFmaJgB', label: 'Adam', accent: 'en-US', gender: 'male', style: '深沉清晰男声', group: 'elevenlabs' }
];

export const TTS_OPENAI_PRESETS: TtsSubPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI 官方',
    badge: '高拟真',
    description: 'gpt-4o-mini-tts / tts-1，支持风格指令',
    baseUrl: 'https://api.openai.com/v1',
    reuseAiCredentials: false,
    model: 'gpt-4o-mini-tts',
    voice: 'nova',
    responseFormat: 'mp3',
    voiceGroup: 'openai',
    modelChips: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd']
  },
  {
    id: 'reuse_ai',
    label: '复用 AI 中转站',
    badge: '省配置',
    description: '沿用上方 AI 接口地址与 Key',
    baseUrl: '',
    reuseAiCredentials: true,
    model: 'tts-1',
    voice: 'nova',
    responseFormat: 'mp3',
    voiceGroup: 'openai',
    modelChips: ['tts-1', 'tts-1-hd', 'gpt-4o-mini-tts']
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    badge: '国内直连',
    description: 'CosyVoice2，国内低延迟',
    baseUrl: 'https://api.siliconflow.cn/v1',
    reuseAiCredentials: false,
    model: 'FunAudioLLM/CosyVoice2-0.5B',
    voice: 'FunAudioLLM/CosyVoice2-0.5B:anna',
    responseFormat: 'mp3',
    voiceGroup: 'siliconflow',
    modelChips: ['FunAudioLLM/CosyVoice2-0.5B']
  },
  {
    id: 'kokoro',
    label: 'Kokoro 自托管',
    badge: '零费用',
    description: '本地 Kokoro-FastAPI 容器',
    baseUrl: 'http://localhost:8880/v1',
    reuseAiCredentials: false,
    model: 'kokoro',
    voice: 'af_heart',
    responseFormat: 'mp3',
    voiceGroup: 'kokoro',
    modelChips: ['kokoro']
  },
  {
    id: 'edge_openai',
    label: 'Edge-TTS 桥接',
    badge: '多口音',
    description: 'openai-edge-tts 容器',
    baseUrl: 'http://localhost:5050/v1',
    reuseAiCredentials: false,
    model: 'tts-1',
    voice: 'en-US-JennyNeural',
    responseFormat: 'mp3',
    voiceGroup: 'edge',
    modelChips: ['tts-1']
  }
];

export const TTS_CUSTOM_PRESETS: TtsSubPreset[] = [
  {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    badge: '播客级',
    description: 'xi-api-key 鉴权，内置请求模板',
    baseUrl: 'https://api.elevenlabs.io/v1/text-to-speech/{{voice}}',
    reuseAiCredentials: false,
    model: 'eleven_multilingual_v2',
    voice: '21m00Tcm4TlvDq8ikWAM',
    responseFormat: 'mp3',
    voiceGroup: 'elevenlabs',
    customMethod: 'POST',
    customApiKeyHeader: 'xi-api-key',
    customHeaders: '{"Accept": "audio/mpeg"}',
    customBodyTemplate: '{"text": "{{text}}", "model_id": "{{model}}"}'
  },
  {
    id: 'generic',
    label: '通用 JSON 接口',
    badge: '模板',
    description: 'POST {text, voice, speed, lang}',
    baseUrl: 'http://localhost:9880/tts',
    reuseAiCredentials: false,
    model: '',
    voice: 'default',
    responseFormat: 'mp3',
    customMethod: 'POST',
    customApiKeyHeader: 'Authorization',
    customHeaders: '',
    customBodyTemplate:
      '{"text": "{{text}}", "voice": "{{voice}}", "speed": {{speed}}, "lang": "{{lang}}"}'
  }
];

export const DEFAULT_TTS_SETTINGS: TtsSettingsPublic = {
  provider: 'browser',
  accent: 'en-US',
  speed: 0.95,
  browserVoiceName: '',
  browserPitch: 1.0,
  hasFishApiKey: false,
  fishApiKeyMasked: '',
  fishModel: 's2.1-pro',
  fishVoiceId: '',
  fishVoiceLabel: '',
  fishLatency: 'balanced',
  baseUrl: 'https://api.openai.com/v1',
  hasApiKey: false,
  apiKeyMasked: '',
  reuseAiCredentials: false,
  model: 'tts-1',
  voice: 'nova',
  responseFormat: 'mp3',
  instructions: '',
  customMethod: 'POST',
  customApiKeyHeader: 'Authorization',
  customHeaders: '',
  customBodyTemplate:
    '{"text": "{{text}}", "voice": "{{voice}}", "speed": {{speed}}, "lang": "{{lang}}"}',
  fallbackToBrowser: true,
  autoPrefetchChapter: false,
  autoPrefetchAfterAiWrite: false
};

/** Extracts a 32-char Fish Audio model id from a raw id or a pasted fish.audio URL */
export function extractFishVoiceId(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/[0-9a-f]{32}/i);
  return match ? match[0].toLowerCase() : trimmed;
}
