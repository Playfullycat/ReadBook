import type { AiModelsListResult, AiReasoningEffort, AiTestResult } from '@readbook/shared';
import { safeOutboundFetch } from './url-guard.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: AiReasoningEffort;
  stream?: boolean;
  timeoutMs?: number;
  responseFormatJson?: boolean;
  mirrorSystemPrompt?: boolean;
  allowPrivateNetwork?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface ChatCompletionResult {
  content: string;
  model: string;
  latencyMs: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export function buildChatCompletionsUrl(baseUrl: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  if (cleaned.endsWith('/chat/completions')) {
    return cleaned;
  }
  try {
    const u = new URL(cleaned);
    if (!u.pathname || u.pathname === '/') {
      return `${cleaned}/v1/chat/completions`;
    }
  } catch {}
  return `${cleaned}/chat/completions`;
}

/**
 * Many third-party reverse-proxied relays (e.g. VeilX / IDE-channel pools) silently drop or
 * overwrite `role: "system"` messages. When structured JSON output is requested, we mirror
 * the system instructions into the first user message so the schema is never lost.
 */
function buildRelaySafeMessages(
  messages: ChatMessage[],
  mirrorSystemToUser: boolean
): ChatMessage[] {
  if (!mirrorSystemToUser) return messages;
  const sys = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join('\n\n');
  if (!sys) return messages;

  let injected = false;
  return messages.map((m) => {
    if (!injected && m.role === 'user') {
      injected = true;
      if (m.content.includes(sys)) return m;
      return {
        role: 'user',
        content: `${sys}\n\n${m.content}`
      };
    }
    return m;
  });
}

export function buildModelsUrl(baseUrl: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  if (cleaned.endsWith('/chat/completions')) {
    return `${cleaned.slice(0, -'/chat/completions'.length)}/models`;
  }
  if (cleaned.endsWith('/models')) {
    return cleaned;
  }
  try {
    const u = new URL(cleaned);
    if (!u.pathname || u.pathname === '/') {
      return `${cleaned}/v1/models`;
    }
  } catch {}
  return `${cleaned}/models`;
}

type TokenLimitParam = 'max_tokens' | 'max_completion_tokens' | 'omit';
type ExplicitReasoningEffort = Exclude<AiReasoningEffort, 'auto'>;

interface ModelCompatHints {
  tokenLimitParam?: TokenLimitParam;
  omitTemperature?: boolean;
  disableResponseFormat?: boolean;
  disableReasoningEffort?: boolean;
  disableStream?: boolean;
  reasoningEffortOverrides?: Record<string, ExplicitReasoningEffort | 'omit'>;
}

const MAX_COMPAT_CACHE_ENTRIES = 200;
const modelCompatCache = new Map<string, ModelCompatHints>();

function mergeCompatHints(
  base: Partial<ModelCompatHints>,
  patch: Partial<ModelCompatHints>
): Partial<ModelCompatHints> {
  const mergedOverrides =
    patch.reasoningEffortOverrides || base.reasoningEffortOverrides
      ? { ...base.reasoningEffortOverrides, ...patch.reasoningEffortOverrides }
      : undefined;
  return {
    ...base,
    ...patch,
    ...(mergedOverrides ? { reasoningEffortOverrides: mergedOverrides } : {})
  };
}

function rememberCompatHint(key: string, patch: Partial<ModelCompatHints>): void {
  if (Object.keys(patch).length === 0) return;
  const existing = modelCompatCache.get(key) ?? {};
  modelCompatCache.delete(key);
  modelCompatCache.set(key, mergeCompatHints(existing, patch));
  if (modelCompatCache.size > MAX_COMPAT_CACHE_ENTRIES) {
    const oldestKey = modelCompatCache.keys().next().value;
    if (oldestKey !== undefined) {
      modelCompatCache.delete(oldestKey);
    }
  }
}

export function resetModelCompatCache(): void {
  modelCompatCache.clear();
}

function normalizeModelName(model: string): string {
  const trimmed = model.trim().toLowerCase();
  const slashIdx = trimmed.lastIndexOf('/');
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
}

export function prefersMaxCompletionTokens(model: string): boolean {
  const name = normalizeModelName(model);
  return /^(?:o[1-9]\d*|gpt-[5-9]\d*|chatgpt-5|codex-mini)(?:[-._]|$)/.test(name);
}

function prefersDefaultTemperatureOnly(
  model: string,
  reasoningEffort?: ExplicitReasoningEffort
): boolean {
  const name = normalizeModelName(model);
  if (/^o[1-9]\d*(?:[-._]|$)/.test(name)) return true;
  if (/^gpt-5(?:$|-(?:mini|nano|pro)(?:[-._]|$)|-\d{4}-\d{2}-\d{2}$)/.test(name)) return true;
  if (/^gpt-[6-9]\d*(?:[-._]|$)/.test(name)) {
    return reasoningEffort !== 'none';
  }
  if (/^gpt-5(?:[-._]|$)/.test(name) && reasoningEffort && reasoningEffort !== 'none') {
    return true;
  }
  return false;
}

function isUnsupportedTokenParamError(
  detail: string,
  param: 'max_tokens' | 'max_completion_tokens'
): boolean {
  if (param === 'max_tokens' && /use ['"`]?max_completion_tokens['"`]?/i.test(detail)) {
    return true;
  }
  if (param === 'max_completion_tokens' && /use ['"`]?max_tokens['"`]?/i.test(detail)) {
    return true;
  }
  const paramPattern = param === 'max_tokens' ? /\bmax_tokens\b/i : /\bmax_completion_tokens\b/i;
  if (!paramPattern.test(detail)) return false;
  return /unsupported|not supported|unknown parameter|unrecognized|unexpected|deprecated|extra_forbidden/i.test(
    detail
  );
}

function isUnsupportedTemperatureError(detail: string): boolean {
  if (!/\btemperature\b/i.test(detail)) return false;
  return /unsupported|not supported|does not support|only the default|cannot be (?:set|used)|reasoning/i.test(
    detail
  );
}

function isReasoningEffortError(detail: string): boolean {
  if (!/\breasoning_effort\b/i.test(detail)) return false;
  return /unsupported|not supported|does not support|unknown|unrecognized|unexpected|invalid|must be|supported values|allowed|extra_forbidden/i.test(
    detail
  );
}

function isReasoningEffortParamUnsupported(detail: string): boolean {
  if (/unsupported value|invalid value|supported values|must be one of|does not support ['"`]?(?:none|minimal|low|medium|high|xhigh)['"`]?/i.test(detail)) {
    return false;
  }
  return /unsupported parameter|unknown parameter|unrecognized|extra_forbidden|not supported with this model/i.test(
    detail
  );
}

function fallbackReasoningEffortValue(
  current: ExplicitReasoningEffort
): ExplicitReasoningEffort | 'omit' {
  if (current === 'none' || current === 'minimal') return 'low';
  if (current === 'xhigh') return 'high';
  return 'omit';
}

function isUnsupportedStreamError(detail: string): boolean {
  return /['"`]?stream['"`]?\s+(?:is\s+)?(?:not supported|unsupported|must be false|cannot be true|not allowed|disabled)|(?:unsupported|unknown|unrecognized|unexpected|invalid)\s+(?:parameter|argument|field)\s*:?\s*['"`]?stream['"`]?|does not support\s+(?:the\s+)?['"`]?stream(?:ing)?['"`]?/i.test(
    detail
  );
}

function isUnsupportedResponseFormatError(detail: string): boolean {
  if (/\bresponse_format\b/i.test(detail)) {
    return /unsupported|not supported|does not support|unknown|unrecognized|unexpected|invalid|extra_forbidden|not allowed/i.test(
      detail
    );
  }
  return /['"`]?json_object['"`]?\s+(?:is\s+)?(?:not supported|unsupported|not allowed)|does not support\s+['"`]?json_object['"`]?/i.test(
    detail
  );
}

function extractPayloadErrorMessage(rawError: unknown): string {
  if (typeof rawError === 'string') return rawError.trim();
  if (
    rawError &&
    typeof rawError === 'object' &&
    typeof (rawError as { message?: unknown }).message === 'string'
  ) {
    return (rawError as { message: string }).message.trim();
  }
  return '';
}

function extractMessageText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((part) =>
        part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : ''
      )
      .join('');
  }
  return '';
}

interface ParsedCompletionPayload {
  content: string;
  finishReason?: string;
  model?: string;
  usage?: ChatCompletionResult['usage'];
}

async function readStreamingOrJsonResponse(
  response: Response,
  onChunkActivity: () => void
): Promise<ParsedCompletionPayload> {
  if (!response.body) {
    const rawText = await response.text();
    return parseNonStreamingCompletionJson(rawText);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let sseBuffer = '';
  let sawSseData = false;
  const rawChunks: string[] = [];
  const contentParts: string[] = [];
  let finishReason: string | undefined;
  let model: string | undefined;
  let usage: ChatCompletionResult['usage'];

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) return;
    if (!line.startsWith('data:')) return;
    sawSseData = true;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') return;
    let parsed: {
      error?: unknown;
      model?: string;
      choices?: Array<{
        finish_reason?: string | null;
        delta?: { content?: unknown };
        message?: { content?: unknown };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };
    try {
      parsed = JSON.parse(dataStr);
    } catch {
      return;
    }
    const streamError = extractPayloadErrorMessage(parsed?.error);
    if (streamError) {
      throw new Error(streamError);
    }
    if (parsed.model) model = parsed.model;
    const choice = parsed.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    const deltaText = extractMessageText(choice?.delta?.content);
    if (deltaText) {
      contentParts.push(deltaText);
    } else if (!contentParts.length && choice?.message?.content) {
      const msgText = extractMessageText(choice.message.content);
      if (msgText) contentParts.push(msgText);
    }
    if (parsed.usage) {
      usage = {
        promptTokens: parsed.usage.prompt_tokens,
        completionTokens: parsed.usage.completion_tokens,
        totalTokens: parsed.usage.total_tokens
      };
    }
  };

  let completed = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      onChunkActivity();
      const decoded = decoder.decode(value, { stream: true });
      if (!sawSseData) {
        rawChunks.push(decoded);
      }
      sseBuffer += decoded;
      let nlIdx = sseBuffer.indexOf('\n');
      while (nlIdx >= 0) {
        processLine(sseBuffer.slice(0, nlIdx));
        sseBuffer = sseBuffer.slice(nlIdx + 1);
        nlIdx = sseBuffer.indexOf('\n');
      }
    }
    const tail = decoder.decode();
    if (tail) {
      if (!sawSseData) rawChunks.push(tail);
      sseBuffer += tail;
    }
    if (sseBuffer.trim()) {
      processLine(sseBuffer);
    }
    completed = true;
  } finally {
    if (!completed) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }

  if (sawSseData) {
    return {
      content: contentParts.join('').trim(),
      finishReason,
      model,
      usage
    };
  }

  return parseNonStreamingCompletionJson(rawChunks.join(''));
}

function parseNonStreamingCompletionJson(rawText: string): ParsedCompletionPayload {
  let data: {
    error?: unknown;
    model?: string;
    choices?: Array<{
      finish_reason?: string;
      message?: { content?: unknown };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`模型接口返回了非 JSON 响应: ${rawText.slice(0, 160)}`);
  }

  if (!data || typeof data !== 'object') {
    throw new Error(`模型接口返回了无效的 JSON 响应: ${rawText.slice(0, 160)}`);
  }

  const payloadError = extractPayloadErrorMessage(data.error);
  if (payloadError) {
    throw new Error(payloadError);
  }

  const choice = data.choices?.[0];
  const content = extractMessageText(choice?.message?.content).trim();
  return {
    content,
    finishReason: choice?.finish_reason,
    model: data.model,
    usage: data.usage
      ? {
          promptTokens: data.usage.prompt_tokens,
          completionTokens: data.usage.completion_tokens,
          totalTokens: data.usage.total_tokens
        }
      : undefined
  };
}

export async function createChatCompletion(
  options: ChatCompletionOptions
): Promise<ChatCompletionResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const endpoint = buildChatCompletionsUrl(options.baseUrl);
  const cacheKey = `${endpoint}::${options.model.trim().toLowerCase()}`;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 45000;
  let timedOut = false;
  let sawStreamActivity = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;

  const armIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  };
  armIdleTimer();

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const startedAt = Date.now();

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (options.apiKey && options.apiKey.trim().length > 0) {
      headers.Authorization = `Bearer ${options.apiKey.trim()}`;
    }

    const shouldMirror = options.mirrorSystemPrompt ?? Boolean(options.responseFormatJson);
    const effectiveMessages = buildRelaySafeMessages(options.messages, shouldMirror);

    const cached = modelCompatCache.get(cacheKey);
    const requestedEffort: ExplicitReasoningEffort | undefined =
      options.reasoningEffort && options.reasoningEffort !== 'auto'
        ? options.reasoningEffort
        : undefined;
    let activeReasoningEffort: ExplicitReasoningEffort | undefined;
    if (requestedEffort && !cached?.disableReasoningEffort) {
      const cachedOverride = cached?.reasoningEffortOverrides?.[requestedEffort];
      activeReasoningEffort =
        cachedOverride === 'omit' ? undefined : (cachedOverride ?? requestedEffort);
    }

    let tokenLimitParam: TokenLimitParam =
      cached?.tokenLimitParam ??
      (prefersMaxCompletionTokens(options.model) ? 'max_completion_tokens' : 'max_tokens');
    let omitTemperature =
      cached?.omitTemperature ??
      prefersDefaultTemperatureOnly(options.model, activeReasoningEffort);
    let useResponseFormat =
      Boolean(options.responseFormatJson) && !cached?.disableResponseFormat;
    let useStream = Boolean(options.stream) && !cached?.disableStream;
    if (useStream) {
      const hardCeilingMs = Math.max(timeoutMs * 4, 360000);
      totalTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, hardCeilingMs);
    }
    const triedTokenParams = new Set<TokenLimitParam>();
    const triedEfforts = new Set<string>();
    let pendingCompatHints: Partial<ModelCompatHints> = {};

    for (let attempt = 0; attempt < 8; attempt++) {
      triedTokenParams.add(tokenLimitParam);
      if (activeReasoningEffort) {
        triedEfforts.add(activeReasoningEffort);
      }
      armIdleTimer();

      const body: Record<string, unknown> = {
        model: options.model,
        messages: effectiveMessages
      };
      if (!omitTemperature) {
        body.temperature = options.temperature ?? 0.3;
      }
      if (options.maxTokens !== undefined) {
        if (tokenLimitParam === 'max_tokens') {
          body.max_tokens = options.maxTokens;
        } else if (tokenLimitParam === 'max_completion_tokens') {
          body.max_completion_tokens = options.maxTokens;
        }
      }
      if (activeReasoningEffort) {
        body.reasoning_effort = activeReasoningEffort;
      }
      if (useResponseFormat) {
        body.response_format = { type: 'json_object' };
      }
      if (useStream) {
        body.stream = true;
      }

      const response = await safeOutboundFetch(
        fetchFn,
        endpoint,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: controller.signal
        },
        { allowPrivateNetwork: options.allowPrivateNetwork ?? true }
      );

      if (!response.ok) {
        const rawText = await response.text();
        let detail = rawText.slice(0, 400);
        try {
          const parsed = JSON.parse(rawText) as { error?: unknown };
          const errMsg = extractPayloadErrorMessage(parsed?.error);
          if (errMsg) {
            detail = errMsg;
          }
        } catch {
        }
        if (response.status === 400 || response.status === 422) {
          if (
            options.maxTokens !== undefined &&
            tokenLimitParam !== 'omit' &&
            isUnsupportedTokenParamError(detail, tokenLimitParam)
          ) {
            const nextTokenParam: TokenLimitParam =
              tokenLimitParam === 'max_tokens' && !triedTokenParams.has('max_completion_tokens')
                ? 'max_completion_tokens'
                : tokenLimitParam === 'max_completion_tokens' && !triedTokenParams.has('max_tokens')
                  ? 'max_tokens'
                  : 'omit';
            if (!triedTokenParams.has(nextTokenParam)) {
              tokenLimitParam = nextTokenParam;
              pendingCompatHints = mergeCompatHints(pendingCompatHints, { tokenLimitParam });
              continue;
            }
          }
          if (activeReasoningEffort && isReasoningEffortError(detail)) {
            if (isReasoningEffortParamUnsupported(detail)) {
              activeReasoningEffort = undefined;
              pendingCompatHints = mergeCompatHints(pendingCompatHints, {
                disableReasoningEffort: true
              });
              continue;
            }
            const nextEffort = fallbackReasoningEffortValue(activeReasoningEffort);
            if (nextEffort === 'omit' || triedEfforts.has(nextEffort)) {
              activeReasoningEffort = undefined;
              if (requestedEffort) {
                pendingCompatHints = mergeCompatHints(pendingCompatHints, {
                  reasoningEffortOverrides: { [requestedEffort]: 'omit' }
                });
              }
              continue;
            }
            activeReasoningEffort = nextEffort;
            if (prefersDefaultTemperatureOnly(options.model, activeReasoningEffort)) {
              omitTemperature = true;
            }
            if (requestedEffort) {
              pendingCompatHints = mergeCompatHints(pendingCompatHints, {
                reasoningEffortOverrides: { [requestedEffort]: nextEffort }
              });
            }
            continue;
          }
          if (!omitTemperature && isUnsupportedTemperatureError(detail)) {
            omitTemperature = true;
            pendingCompatHints = mergeCompatHints(pendingCompatHints, { omitTemperature: true });
            continue;
          }
          if (useStream && isUnsupportedStreamError(detail)) {
            useStream = false;
            if (totalTimer) {
              clearTimeout(totalTimer);
              totalTimer = null;
            }
            pendingCompatHints = mergeCompatHints(pendingCompatHints, { disableStream: true });
            continue;
          }
          if (useResponseFormat && isUnsupportedResponseFormatError(detail)) {
            useResponseFormat = false;
            pendingCompatHints = mergeCompatHints(pendingCompatHints, {
              disableResponseFormat: true
            });
            continue;
          }
        }
        throw new Error(`HTTP ${response.status}: ${detail}`);
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const parsed =
        useStream && !contentType.includes('application/json')
          ? await readStreamingOrJsonResponse(response, () => {
              sawStreamActivity = true;
              armIdleTimer();
            })
          : parseNonStreamingCompletionJson(await response.text());

      const latencyMs = Date.now() - startedAt;

      if (!parsed.content) {
        if (parsed.finishReason === 'length') {
          const limitField = tokenLimitParam === 'omit' ? '输出' : tokenLimitParam;
          throw new Error(`模型输出因 ${limitField} 长度上限被截断（思考 Token 耗尽）`);
        }
        throw new Error('模型返回内容为空，请检查接口格式或模型名称');
      }

      rememberCompatHint(cacheKey, pendingCompatHints);

      return {
        content: parsed.content,
        model: parsed.model || options.model,
        latencyMs,
        usage: parsed.usage
      };
    }

    throw new Error('模型请求参数兼容重试次数已达上限');
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      if (!timedOut && options.signal?.aborted) {
        throw new Error('请求已取消');
      }
      if (sawStreamActivity) {
        throw new Error(`模型流式输出中断或空闲超时（>${timeoutMs}ms），请检查网络或调大超时时间`);
      }
      throw new Error(`请求超时（>${timeoutMs}ms），请检查网络或调大超时时间`);
    }
    if (err instanceof TypeError && /fetch failed/i.test(err.message)) {
      const cause = (err as TypeError & { cause?: { code?: string; message?: string } }).cause;
      throw new Error(
        `网络请求中断 (${cause?.code || cause?.message || err.message})`
      );
    }
    throw err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (totalTimer) clearTimeout(totalTimer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

const NON_CHAT_MODEL_RE =
  /(?:^|\/)(?:text-embedding|embedding|whisper|tts-|gpt-image|dall-e|omni-moderation|text-moderation|babbage|davinci|sora|veo|imagen|lyria)|(?:-(?:tts|embedding|transcribe|realtime|audio-preview|moderation|image))/i;

function modelSortPriority(id: string): number {
  const name = normalizeModelName(id);
  if (/^gpt-6\.3/.test(name)) return 10;
  if (/^gpt-6\./.test(name) || /^gpt-6-/.test(name)) return 15;
  if (/^gpt-5/.test(name)) return 20;
  if (/^o[3-9]/.test(name)) return 25;
  if (/^gemini-4/.test(name)) return 30;
  if (/^gemini-3/.test(name)) return 35;
  if (/^deepseek-/.test(name)) return 40;
  if (/^claude-/.test(name)) return 45;
  if (/^gpt-4/.test(name)) return 50;
  if (/^gemini-/.test(name)) return 55;
  if (/^qwen/.test(name)) return 60;
  return 100;
}

export async function listAvailableAiModels(params: {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  allowPrivateNetwork?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<AiModelsListResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const endpoint = buildModelsUrl(params.baseUrl);
  const controller = new AbortController();
  const timeoutMs = Math.min(params.timeoutMs ?? 15000, 20000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    const headers: Record<string, string> = {};
    if (params.apiKey && params.apiKey.trim().length > 0) {
      headers.Authorization = `Bearer ${params.apiKey.trim()}`;
    }

    const response = await safeOutboundFetch(
      fetchFn,
      endpoint,
      {
        method: 'GET',
        headers,
        signal: controller.signal
      },
      { allowPrivateNetwork: params.allowPrivateNetwork ?? true }
    );

    const latencyMs = Date.now() - startedAt;
    const rawText = await response.text();
    if (!response.ok) {
      let detail = rawText.slice(0, 240);
      try {
        const parsed = JSON.parse(rawText) as { error?: { message?: string } };
        if (parsed.error?.message) detail = parsed.error.message;
      } catch {}
      return { ok: false, models: [], latencyMs, error: `HTTP ${response.status}: ${detail}` };
    }

    let payload: {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    try {
      payload = JSON.parse(rawText);
    } catch {
      return { ok: false, models: [], latencyMs, error: '接口未返回合法的 JSON 模型列表' };
    }

    const rawIds: string[] = [];
    if (Array.isArray(payload.data)) {
      for (const item of payload.data) {
        if (typeof item?.id === 'string' && item.id.trim()) {
          rawIds.push(item.id.trim());
        }
      }
    } else if (Array.isArray(payload.models)) {
      for (const item of payload.models) {
        const id = typeof item?.id === 'string' ? item.id : item?.name;
        if (typeof id === 'string' && id.trim()) {
          rawIds.push(id.trim().replace(/^models\//, ''));
        }
      }
    }

    const unique = Array.from(new Set(rawIds));
    const chatFiltered = unique.filter((id) => !NON_CHAT_MODEL_RE.test(id));
    const finalList = (chatFiltered.length > 0 ? chatFiltered : unique).sort((a, b) => {
      const diff = modelSortPriority(a) - modelSortPriority(b);
      return diff !== 0 ? diff : a.localeCompare(b);
    });

    return { ok: true, models: finalList, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, models: [], latencyMs, error: `拉取模型列表超时（>${timeoutMs}ms）` };
    }
    return {
      ok: false,
      models: [],
      latencyMs,
      error: err instanceof Error ? err.message : String(err)
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testAiConnection(params: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  reasoningEffort?: AiReasoningEffort;
  timeoutMs?: number;
  allowPrivateNetwork?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<AiTestResult> {
  const startedAt = Date.now();
  try {
    const result = await createChatCompletion({
      baseUrl: params.baseUrl,
      apiKey: params.apiKey,
      model: params.model,
      reasoningEffort: params.reasoningEffort,
      timeoutMs: Math.min(params.timeoutMs ?? 20000, 30000),
      maxTokens: 2048,
      temperature: 0,
      allowPrivateNetwork: params.allowPrivateNetwork,
      messages: [
        { role: 'system', content: 'Reply concisely with OK and a 3-word English phrase.' },
        { role: 'user', content: 'Ping' }
      ],
      fetchImpl: params.fetchImpl
    });

    return {
      ok: true,
      model: result.model,
      latencyMs: result.latencyMs,
      replyPreview: result.content.slice(0, 120)
    };
  } catch (err) {
    return {
      ok: false,
      model: params.model,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
