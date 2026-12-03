import type { AiTestResult } from '@readbook/shared';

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
  timeoutMs?: number;
  responseFormatJson?: boolean;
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
    // If user entered a bare domain like https://aihub.dog without /v1, normalize to /v1/chat/completions
    if (!u.pathname || u.pathname === '/') {
      return `${cleaned}/v1/chat/completions`;
    }
  } catch {
    // Fall through to standard append
  }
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

export async function createChatCompletion(
  options: ChatCompletionOptions
): Promise<ChatCompletionResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const endpoint = buildChatCompletionsUrl(options.baseUrl);
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 45000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (options.apiKey && options.apiKey.trim().length > 0) {
      headers.Authorization = `Bearer ${options.apiKey.trim()}`;
    }

    const effectiveMessages = buildRelaySafeMessages(
      options.messages,
      Boolean(options.responseFormatJson)
    );

    const body: Record<string, unknown> = {
      model: options.model,
      messages: effectiveMessages,
      temperature: options.temperature ?? 0.3
    };
    if (options.maxTokens !== undefined) {
      body.max_tokens = options.maxTokens;
    }
    if (options.responseFormatJson) {
      body.response_format = { type: 'json_object' };
    }

    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });

    const latencyMs = Date.now() - startedAt;
    const rawText = await response.text();

    if (!response.ok) {
      let detail = rawText.slice(0, 240);
      try {
        const parsed = JSON.parse(rawText) as { error?: { message?: string } };
        if (parsed.error?.message) {
          detail = parsed.error.message;
        }
      } catch {
        // Keep rawText slice
      }
      // Some OpenAI-compatible relays/models reject response_format: json_object
      if (
        options.responseFormatJson &&
        (response.status === 400 || response.status === 422) &&
        /response_format|json_object/i.test(detail)
      ) {
        clearTimeout(timer);
        return createChatCompletion({
          ...options,
          responseFormatJson: false
        });
      }
      throw new Error(`HTTP ${response.status}: ${detail}`);
    }

    const data = JSON.parse(rawText) as {
      model?: string;
      choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };

    const choice = data.choices?.[0];
    const content = choice?.message?.content?.trim();
    if (!content) {
      if (choice?.finish_reason === 'length') {
        throw new Error('模型输出因 max_tokens 长度上限被截断（思考 Token 耗尽）');
      }
      throw new Error('模型返回内容为空，请检查接口格式或模型名称');
    }

    return {
      content,
      model: data.model || options.model,
      latencyMs,
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens
          }
        : undefined
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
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
    clearTimeout(timer);
  }
}

export async function testAiConnection(params: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<AiTestResult> {
  const startedAt = Date.now();
  try {
    const result = await createChatCompletion({
      baseUrl: params.baseUrl,
      apiKey: params.apiKey,
      model: params.model,
      timeoutMs: Math.min(params.timeoutMs ?? 20000, 30000),
      maxTokens: 512,
      temperature: 0,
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
