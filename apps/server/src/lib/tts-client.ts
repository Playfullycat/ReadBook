import type {
  FishVoiceItem,
  FishVoiceListResponse,
  TtsAccent,
  TtsCustomMethod,
  TtsFishLatency,
  TtsProvider,
  TtsResponseFormat
} from '@readbook/shared';
import { safeOutboundFetch } from './url-guard.js';

export const FISH_AUDIO_API_BASE = 'https://api.fish.audio';
const FISH_AUDIO_ASSET_BASE = 'https://public-platform.r2.fish.audio';
const MAX_TTS_AUDIO_BYTES = 20 * 1024 * 1024;

export interface TtsSynthesizeOptions {
  provider: Exclude<TtsProvider, 'browser'>;
  text: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  voice: string;
  accent: TtsAccent;
  speed: number;
  responseFormat: TtsResponseFormat;
  instructions?: string;
  customMethod?: TtsCustomMethod;
  customApiKeyHeader?: string;
  customHeaders?: string;
  customBodyTemplate?: string;
  fishLatency?: TtsFishLatency;
  timeoutMs?: number;
  allowPrivateNetwork?: boolean;
  fetchImpl?: typeof fetch;
}

export interface TtsSynthesizeResult {
  audio: Buffer;
  contentType: string;
  latencyMs: number;
}

export function buildOpenAiSpeechUrl(baseUrl: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  if (/\/audio\/speech$/i.test(cleaned)) {
    return cleaned;
  }
  try {
    const u = new URL(cleaned);
    if (!u.pathname || u.pathname === '/') {
      return `${cleaned}/v1/audio/speech`;
    }
  } catch {}
  return `${cleaned}/audio/speech`;
}

export function mimeForTtsFormat(format: TtsResponseFormat): string {
  switch (format) {
    case 'opus':
      return 'audio/ogg';
    case 'wav':
      return 'audio/wav';
    case 'aac':
      return 'audio/aac';
    case 'mp3':
    default:
      return 'audio/mpeg';
  }
}

export function renderTtsTemplate(
  template: string,
  vars: Record<string, string | number>,
  mode: 'url' | 'json' | 'header'
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    if (!(key in vars)) return match;
    const val = vars[key];
    if (mode === 'url') {
      return encodeURIComponent(String(val));
    }
    if (mode === 'header') {
      return String(val).replace(/[\r\n]+/g, ' ');
    }
    if (typeof val === 'number') {
      return String(val);
    }
    return JSON.stringify(String(val)).slice(1, -1);
  });
}

function tryExtractAudioFromJson(
  rawText: string,
  fallbackMime: string
): { audio: Buffer; contentType: string } | null {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    const candidate =
      parsed.audio ?? parsed.audio_base64 ?? parsed.audioContent ?? parsed.data;
    if (typeof candidate === 'string' && candidate.trim().length > 16) {
      let b64 = candidate.trim();
      let mime = fallbackMime;
      const dataUrlMatch = /^data:(audio\/[a-z0-9.+-]+);base64,(.+)$/i.exec(b64);
      if (dataUrlMatch) {
        mime = dataUrlMatch[1];
        b64 = dataUrlMatch[2];
      }
      const buf = Buffer.from(b64, 'base64');
      if (buf.byteLength > 0) {
        return { audio: buf, contentType: mime };
      }
    }
  } catch {
    // Not valid JSON
  }
  return null;
}

function extractErrorDetail(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '上游服务返回空错误响应';
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: string | { message?: string };
      message?: string;
      detail?: string | { message?: string };
    };
    if (typeof parsed.error === 'string' && parsed.error) return parsed.error;
    if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) {
      return parsed.error.message;
    }
    if (typeof parsed.message === 'string' && parsed.message) return parsed.message;
    if (typeof parsed.detail === 'string' && parsed.detail) return parsed.detail;
    if (parsed.detail && typeof parsed.detail === 'object' && parsed.detail.message) {
      return parsed.detail.message;
    }
  } catch {
    // Fall back to plain text slice
  }
  return trimmed.slice(0, 260);
}

export async function synthesizeSpeech(
  options: TtsSynthesizeOptions
): Promise<TtsSynthesizeResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 25000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  const fallbackMime = mimeForTtsFormat(
    options.provider === 'fish_audio' && options.responseFormat === 'aac'
      ? 'mp3'
      : options.responseFormat
  );

  try {
    let endpoint = '';
    let method: 'POST' | 'GET' = 'POST';
    const headers: Record<string, string> = {};
    let body: string | undefined;

    if (options.provider === 'fish_audio') {
      const key = options.apiKey?.trim();
      if (!key) {
        throw new Error('请先在 TTS 设置中填写 Fish Audio API Key');
      }
      const base = (options.baseUrl.trim() || FISH_AUDIO_API_BASE).replace(/\/+$/, '');
      endpoint = /\/v1\/tts$/i.test(base) ? base : `${base}/v1/tts`;
      method = 'POST';
      headers['Content-Type'] = 'application/json';
      headers.Authorization = `Bearer ${key}`;
      headers.model = options.model.trim() || 's2.1-pro';

      // Fish Audio supports mp3 / wav / pcm / opus
      const fishFormat = options.responseFormat === 'aac' ? 'mp3' : options.responseFormat;
      const payload: Record<string, unknown> = {
        text: options.text,
        format: fishFormat,
        latency: options.fishLatency ?? 'balanced',
        normalize: true,
        prosody: {
          speed: Number(Math.min(2.0, Math.max(0.5, options.speed)).toFixed(2)),
          volume: 0
        }
      };
      if (fishFormat === 'mp3') {
        payload.mp3_bitrate = 128;
      }
      const voiceId = options.voice.trim();
      if (voiceId) {
        payload.reference_id = voiceId;
      }
      body = JSON.stringify(payload);
    } else if (options.provider === 'openai_compatible') {
      if (!options.baseUrl.trim()) {
        throw new Error('未配置 TTS 接口地址，请在系统设置中填写 Base URL 或启用复用 AI 配置');
      }
      endpoint = buildOpenAiSpeechUrl(options.baseUrl);
      method = 'POST';
      headers['Content-Type'] = 'application/json';
      if (options.apiKey && options.apiKey.trim().length > 0) {
        headers.Authorization = `Bearer ${options.apiKey.trim()}`;
      }

      const payload: Record<string, unknown> = {
        model: options.model.trim() || 'tts-1',
        input: options.text,
        voice: options.voice.trim() || 'nova',
        response_format: options.responseFormat,
        speed: Number(Math.min(4.0, Math.max(0.25, options.speed)).toFixed(2))
      };

      if (options.instructions && options.instructions.trim().length > 0) {
        payload.instructions = options.instructions.trim();
      }
      body = JSON.stringify(payload);
    } else {
      if (!options.baseUrl.trim()) {
        throw new Error('未配置自定义 HTTP TTS 接口 URL');
      }
      const templateVars: Record<string, string | number> = {
        text: options.text,
        voice: options.voice.trim(),
        speed: Number(options.speed.toFixed(2)),
        lang: options.accent,
        model: options.model.trim(),
        format: options.responseFormat,
        apiKey: options.apiKey?.trim() ?? ''
      };

      endpoint = renderTtsTemplate(options.baseUrl.trim(), templateVars, 'url');
      method = options.customMethod ?? 'POST';

      const customHeadersRaw = options.customHeaders?.trim();
      const customHeaderLower = new Set<string>();
      if (customHeadersRaw) {
        let parsedHeaders: Record<string, unknown>;
        try {
          parsedHeaders = JSON.parse(customHeadersRaw) as Record<string, unknown>;
        } catch {
          throw new Error('自定义请求头 JSON 格式有误，请检查 TTS 配置');
        }
        if (parsedHeaders && typeof parsedHeaders === 'object' && !Array.isArray(parsedHeaders)) {
          for (const [k, v] of Object.entries(parsedHeaders)) {
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
              const renderedVal = renderTtsTemplate(String(v), templateVars, 'header').trim();
              if (renderedVal.length > 0) {
                headers[k] = renderedVal;
                customHeaderLower.add(k.toLowerCase());
              }
            }
          }
        }
      }

      const authHeaderName = (options.customApiKeyHeader ?? 'Authorization').trim();
      if (
        options.apiKey &&
        options.apiKey.trim().length > 0 &&
        authHeaderName.length > 0 &&
        !customHeaderLower.has(authHeaderName.toLowerCase())
      ) {
        const cleanKey = options.apiKey.trim();
        if (
          authHeaderName.toLowerCase() === 'authorization' &&
          !/^(Bearer|Basic|Token|ApiKey)\s+/i.test(cleanKey)
        ) {
          headers[authHeaderName] = `Bearer ${cleanKey}`;
        } else {
          headers[authHeaderName] = cleanKey;
        }
      }

      if (method === 'POST') {
        if (!customHeaderLower.has('content-type')) {
          headers['Content-Type'] = 'application/json';
        }
        const tpl =
          options.customBodyTemplate?.trim() ||
          '{"text": "{{text}}", "voice": "{{voice}}", "speed": {{speed}}, "lang": "{{lang}}"}';
        let renderedBody = renderTtsTemplate(tpl, templateVars, 'json');
        // Clean optional empty reference_id for Fish Audio when user leaves voice blank
        try {
          const parsedObj = JSON.parse(renderedBody) as Record<string, unknown>;
          if (
            parsedObj &&
            typeof parsedObj === 'object' &&
            !Array.isArray(parsedObj) &&
            parsedObj.reference_id === ''
          ) {
            delete parsedObj.reference_id;
            renderedBody = JSON.stringify(parsedObj);
          }
        } catch {
          // Non-JSON custom body template; send as-is
        }
        body = renderedBody;
      }
    }

    const response = await safeOutboundFetch(
      fetchFn,
      endpoint,
      {
        method,
        headers,
        body,
        signal: controller.signal
      },
      { allowPrivateNetwork: options.allowPrivateNetwork ?? true }
    );

    const latencyMs = Date.now() - startedAt;
    const rawContentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      const detail = extractErrorDetail(errText);
      if (options.provider === 'fish_audio') {
        throw new Error(friendlyFishError(response.status, detail));
      }
      if (response.status === 401 || response.status === 403) {
        throw new Error(`HTTP ${response.status}: API Key 无效或无权限（${detail}）`);
      }
      throw new Error(`HTTP ${response.status}: ${detail}`);
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > MAX_TTS_AUDIO_BYTES) {
      throw new Error('TTS 接口返回的音频体积超出 20MB 安全上限');
    }

    const arrayBuf = await response.arrayBuffer();
    const audioBuf = Buffer.from(arrayBuf);

    if (audioBuf.byteLength > MAX_TTS_AUDIO_BYTES) {
      throw new Error('TTS 接口返回的音频体积超出 20MB 安全上限');
    }

    if (audioBuf.byteLength === 0) {
      throw new Error('TTS 接口返回的音频数据为空');
    }

    if (rawContentType.includes('json') || rawContentType.startsWith('text/')) {
      const asText = audioBuf.toString('utf8');
      const extracted = tryExtractAudioFromJson(asText, fallbackMime);
      if (extracted) {
        return {
          audio: extracted.audio,
          contentType: extracted.contentType,
          latencyMs
        };
      }
      throw new Error(`TTS 接口返回了非音频内容 (${rawContentType}): ${extractErrorDetail(asText)}`);
    }

    const contentType = rawContentType.startsWith('audio/') ? rawContentType : fallbackMime;

    return {
      audio: audioBuf,
      contentType,
      latencyMs
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`TTS 请求超时（>${timeoutMs}ms），请检查接口地址或网络状态`);
    }
    if (err instanceof TypeError && /fetch failed/i.test(err.message)) {
      const cause = (err as TypeError & { cause?: { code?: string } }).cause;
      throw new Error(
        `无法连接 TTS 服务（${cause?.code ?? '网络错误'}），请检查接口地址、代理或服务器网络`
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function friendlyFishError(status: number, detail: string): string {
  if (status === 401 || status === 403) {
    return `Fish Audio API Key 无效或已过期 (HTTP ${status})，请在 fish.audio 控制台重新生成`;
  }
  if (status === 402) {
    return 'Fish Audio 账户余额不足 (HTTP 402)，请前往 fish.audio 充值或切换免费引擎';
  }
  if (status === 404 || /reference|model not found/i.test(detail)) {
    return `Fish Audio 找不到该音色 (HTTP ${status})，请重新选择音色或清空 reference_id`;
  }
  if (status === 429) {
    return 'Fish Audio 请求过于频繁 (HTTP 429)，请稍后再试';
  }
  return `Fish Audio HTTP ${status}: ${detail}`;
}

function toFishAssetUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const val = raw.trim();
  if (/^https?:\/\//i.test(val)) return val;
  return `${FISH_AUDIO_ASSET_BASE}/${val.replace(/^\/+/, '')}`;
}

interface RawFishModel {
  _id?: string;
  id?: string;
  type?: string;
  title?: string;
  description?: string;
  cover_image?: string;
  tags?: unknown[];
  languages?: unknown[];
  like_count?: number;
  task_count?: number;
  samples?: Array<{ audio?: string; text?: string; title?: string }>;
  author?: { nickname?: string };
}

export function mapFishModel(raw: RawFishModel): FishVoiceItem | null {
  const id = String(raw._id ?? raw.id ?? '').trim();
  if (!id) return null;
  if (raw.type && raw.type !== 'tts') return null;
  const sample = Array.isArray(raw.samples) ? raw.samples.find((s) => s && s.audio) : undefined;
  return {
    id,
    title: (raw.title ?? '').trim() || id.slice(0, 8),
    description: (raw.description ?? '').trim().slice(0, 160),
    authorName: (raw.author?.nickname ?? '').trim(),
    likeCount: Number(raw.like_count ?? 0) || 0,
    taskCount: Number(raw.task_count ?? 0) || 0,
    tags: Array.isArray(raw.tags) ? raw.tags.map(String).slice(0, 4) : [],
    languages: Array.isArray(raw.languages) ? raw.languages.map(String) : [],
    coverUrl: toFishAssetUrl(raw.cover_image),
    sampleAudioUrl: toFishAssetUrl(sample?.audio),
    sampleText: sample?.text?.trim() || null
  };
}

export async function listFishVoices(params: {
  apiKey?: string;
  query?: string;
  self?: boolean;
  page?: number;
  pageSize?: number;
  language?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<FishVoiceListResponse> {
  const fetchFn = params.fetchImpl ?? fetch;
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 12;
  const url = new URL(`${FISH_AUDIO_API_BASE}/model`);
  url.searchParams.set('page_size', String(pageSize));
  url.searchParams.set('page_number', String(page));
  if (params.query && params.query.trim()) {
    url.searchParams.set('title', params.query.trim());
  }
  if (params.self) {
    url.searchParams.set('self', 'true');
    url.searchParams.set('sort_by', 'created_at');
  } else {
    url.searchParams.set('sort_by', 'score');
    if (params.language && params.language.trim()) {
      url.searchParams.set('language', params.language.trim());
    }
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (params.apiKey && params.apiKey.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  } else if (params.self) {
    throw new Error('查看「我的音色」需要先填写 Fish Audio API Key');
  }

  const controller = new AbortController();
  const timeoutMs = params.timeoutMs ?? 15000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url.toString(), {
      method: 'GET',
      headers,
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(friendlyFishError(res.status, extractErrorDetail(text)));
    }
    const data = JSON.parse(text) as { total?: number; items?: RawFishModel[] };
    const items = (Array.isArray(data.items) ? data.items : [])
      .map(mapFishModel)
      .filter((v): v is FishVoiceItem => v !== null);
    return {
      total: Number(data.total ?? items.length) || items.length,
      page,
      pageSize,
      items
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('获取 Fish Audio 音色列表超时，请检查服务器网络');
    }
    if (err instanceof TypeError && /fetch failed/i.test(err.message)) {
      throw new Error('无法连接 api.fish.audio，请检查服务器网络或代理');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
