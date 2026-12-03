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
  return `${cleaned}/chat/completions`;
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

    const body: Record<string, unknown> = {
      model: options.model,
      messages: options.messages,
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
      choices?: Array<{ message?: { content?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };

    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) {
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
      maxTokens: 32,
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
