import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildModelsUrl,
  createChatCompletion,
  listAvailableAiModels,
  prefersMaxCompletionTokens,
  resetModelCompatCache,
  testAiConnection
} from '../lib/ai-client.js';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';

function okJsonResponse(content: string, model = 'gpt-5-mini'): Response {
  return new Response(
    JSON.stringify({
      model,
      choices: [{ finish_reason: 'stop', message: { content } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('AI Client OpenAI Parameter Compatibility', () => {
  beforeEach(() => {
    resetModelCompatCache();
  });

  it('proactively uses max_completion_tokens and omits temperature for GPT-5 and o-series models', async () => {
    expect(prefersMaxCompletionTokens('gpt-5')).toBe(true);
    expect(prefersMaxCompletionTokens('gpt-5-mini')).toBe(true);
    expect(prefersMaxCompletionTokens('gpt-5.2')).toBe(true);
    expect(prefersMaxCompletionTokens('openai/o4-mini')).toBe(true);
    expect(prefersMaxCompletionTokens('o3')).toBe(true);
    expect(prefersMaxCompletionTokens('gpt-4o-mini')).toBe(false);
    expect(prefersMaxCompletionTokens('deepseek-chat')).toBe(false);

    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      seenBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      return okJsonResponse('OK. Bright morning sun.', 'gpt-5-mini');
    };

    const result = await testAiConnection({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-5-mini',
      fetchImpl
    });

    expect(result.ok).toBe(true);
    expect(seenBodies).toHaveLength(1);
    expect(seenBodies[0].max_completion_tokens).toBe(2048);
    expect(seenBodies[0].max_tokens).toBeUndefined();
    expect(seenBodies[0].temperature).toBeUndefined();
  });

  it('retries with max_completion_tokens on HTTP 400 and caches the hint for subsequent requests', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      seenBodies.push(body);
      if ('max_tokens' in body) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return okJsonResponse('OK', 'custom-openai-alias');
    };

    const first = await createChatCompletion({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'custom-openai-alias',
      maxTokens: 1024,
      temperature: 0.2,
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl
    });
    expect(first.content).toBe('OK');
    expect(seenBodies).toHaveLength(2);
    expect(seenBodies[0].max_tokens).toBe(1024);
    expect(seenBodies[1].max_tokens).toBeUndefined();
    expect(seenBodies[1].max_completion_tokens).toBe(1024);

    const second = await createChatCompletion({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'custom-openai-alias',
      maxTokens: 512,
      temperature: 0.2,
      messages: [{ role: 'user', content: 'Again' }],
      fetchImpl
    });
    expect(second.content).toBe('OK');
    expect(seenBodies).toHaveLength(3);
    expect(seenBodies[2].max_tokens).toBeUndefined();
    expect(seenBodies[2].max_completion_tokens).toBe(512);
  });

  it('chains 400 fallbacks across max_tokens, temperature, and response_format without losing mirrored instructions', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      seenBodies.push(body);
      if ('max_tokens' in body) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if ('temperature' in body) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported value: 'temperature' does not support 0.15 with this model. Only the default (1) value is supported."
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if ('response_format' in body) {
        return new Response(
          JSON.stringify({
            error: { message: 'response_format json_object is not supported' }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return okJsonResponse('{"ok":true}', 'strict-reasoning-alias');
    };

    const result = await createChatCompletion({
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      model: 'strict-reasoning-alias',
      maxTokens: 4096,
      temperature: 0.15,
      responseFormatJson: true,
      messages: [
        { role: 'system', content: 'Return JSON only.' },
        { role: 'user', content: 'Analyze this.' }
      ],
      fetchImpl
    });

    expect(result.content).toBe('{"ok":true}');
    expect(seenBodies).toHaveLength(4);
    const finalBody = seenBodies[3];
    expect(finalBody.max_tokens).toBeUndefined();
    expect(finalBody.max_completion_tokens).toBe(4096);
    expect(finalBody.temperature).toBeUndefined();
    expect(finalBody.response_format).toBeUndefined();
    const userMsg = (finalBody.messages as Array<{ role: string; content: string }>).find(
      (m) => m.role === 'user'
    );
    expect(userMsg?.content).toContain('Return JSON only.');
  });

  it('falls back from max_completion_tokens to max_tokens on legacy relays that reject max_completion_tokens', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      seenBodies.push(body);
      if ('max_completion_tokens' in body) {
        return new Response(
          JSON.stringify({
            error: { message: "Unknown parameter: 'max_completion_tokens'." }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return okJsonResponse('OK', 'gpt-5-mini');
    };

    const result = await createChatCompletion({
      baseUrl: 'https://legacy-proxy.example.com/v1',
      apiKey: 'sk-legacy',
      model: 'gpt-5-mini',
      maxTokens: 1024,
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl
    });

    expect(result.content).toBe('OK');
    expect(seenBodies).toHaveLength(2);
    expect(seenBodies[0].max_completion_tokens).toBe(1024);
    expect(seenBodies[1].max_completion_tokens).toBeUndefined();
    expect(seenBodies[1].max_tokens).toBe(1024);
  });

  it('does not swallow max_tokens value-out-of-range 400 errors as unsupported parameter', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls++;
      return new Response(
        JSON.stringify({
          error: { message: "Invalid 'max_tokens': integer above maximum value 4096" }
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    };

    await expect(
      createChatCompletion({
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        model: 'gpt-4o-mini',
        maxTokens: 99999,
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl
      })
    ).rejects.toThrow(/integer above maximum value 4096/);
    expect(calls).toBe(1);
  });

  it('proactively supports gpt-6.3-astra with max_completion_tokens, omitted temperature, and reasoning_effort', async () => {
    expect(prefersMaxCompletionTokens('gpt-6.3-astra')).toBe(true);
    expect(prefersMaxCompletionTokens('gpt-6.2-sol')).toBe(true);
    expect(prefersMaxCompletionTokens('gpt-6.1-terra')).toBe(true);
    expect(prefersMaxCompletionTokens('gpt-6-luna')).toBe(true);

    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      seenBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
      return okJsonResponse('OK. Crisp autumn wind.', 'gpt-6.3-astra');
    };

    const result = await testAiConnection({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-6.3-astra',
      reasoningEffort: 'high',
      fetchImpl
    });

    expect(result.ok).toBe(true);
    expect(seenBodies).toHaveLength(1);
    expect(seenBodies[0].max_completion_tokens).toBe(2048);
    expect(seenBodies[0].max_tokens).toBeUndefined();
    expect(seenBodies[0].temperature).toBeUndefined();
    expect(seenBodies[0].reasoning_effort).toBe('high');
  });

  it('steps unsupported reasoning_effort value (minimal -> low) on gpt-6.3-astra without breaking high', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      seenBodies.push(body);
      if (body.reasoning_effort === 'minimal') {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported value: 'reasoning_effort' does not support 'minimal' with this model. Supported values: 'low', 'medium', 'high', 'xhigh'."
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return okJsonResponse('OK', 'gpt-6.3-astra');
    };

    const first = await createChatCompletion({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-6.3-astra',
      maxTokens: 1024,
      reasoningEffort: 'minimal',
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl
    });
    expect(first.content).toBe('OK');
    expect(seenBodies).toHaveLength(2);
    expect(seenBodies[0].reasoning_effort).toBe('minimal');
    expect(seenBodies[1].reasoning_effort).toBe('low');

    const second = await createChatCompletion({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-6.3-astra',
      maxTokens: 1024,
      reasoningEffort: 'high',
      messages: [{ role: 'user', content: 'Deep' }],
      fetchImpl
    });
    expect(second.content).toBe('OK');
    expect(seenBodies).toHaveLength(3);
    expect(seenBodies[2].reasoning_effort).toBe('high');
  });

  it('drops reasoning_effort and caches hint when a non-reasoning model rejects the parameter', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      seenBodies.push(body);
      if ('reasoning_effort' in body) {
        return new Response(
          JSON.stringify({
            error: {
              message: "Unsupported parameter: 'reasoning_effort' is not supported with this model."
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return okJsonResponse('OK', 'gpt-4o');
    };

    await createChatCompletion({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      maxTokens: 512,
      reasoningEffort: 'low',
      messages: [{ role: 'user', content: 'One' }],
      fetchImpl
    });
    await createChatCompletion({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      maxTokens: 512,
      reasoningEffort: 'high',
      messages: [{ role: 'user', content: 'Two' }],
      fetchImpl
    });

    expect(seenBodies).toHaveLength(3);
    expect(seenBodies[0].reasoning_effort).toBe('low');
    expect(seenBodies[1].reasoning_effort).toBeUndefined();
    expect(seenBodies[2].reasoning_effort).toBeUndefined();
  });

  it('lists and prioritizes chat models via /models and guards cross-origin key reuse on /api/settings/fetch-models', async () => {
    expect(buildModelsUrl('https://api.openai.com/v1')).toBe('https://api.openai.com/v1/models');
    expect(buildModelsUrl('https://api.openai.com')).toBe('https://api.openai.com/v1/models');
    expect(buildModelsUrl('https://api.openai.com/v1/chat/completions')).toBe(
      'https://api.openai.com/v1/models'
    );

    const mockFetch: typeof fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'text-embedding-3-large' },
              { id: 'whisper-1' },
              { id: 'gpt-4o-mini' },
              { id: 'gpt-6.3-astra' },
              { id: 'gpt-6.1-terra' },
              { id: 'tts-1' }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      expect(body.reasoning_effort).toBe('low');
      return okJsonResponse('OK. Clear sky today.', String(body.model || 'gpt-6.1-terra'));
    };

    const listed = await listAvailableAiModels({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      fetchImpl: mockFetch
    });
    expect(listed.ok).toBe(true);
    expect(listed.models).toEqual(['gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-4o-mini']);

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app } = createAppWithServices({ config, dbCtx, fetchImpl: mockFetch });
    try {
      const putRes = await app.request('/api/settings/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-saved-secret',
          fastModel: 'gpt-6.1-terra',
          strongModel: 'gpt-6.3-astra',
          fastReasoningEffort: 'low',
          strongReasoningEffort: 'high',
          timeoutMs: 90000,
          concurrency: 3
        })
      });
      expect(putRes.status).toBe(200);
      const updated = (await putRes.json()) as {
        ai: { fastReasoningEffort: string; strongReasoningEffort: string };
      };
      expect(updated.ai.fastReasoningEffort).toBe('low');
      expect(updated.ai.strongReasoningEffort).toBe('high');

      const fetchOkRes = await app.request('/api/settings/fetch-models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: 'https://api.openai.com/v1' })
      });
      expect(fetchOkRes.status).toBe(200);
      const fetchedData = (await fetchOkRes.json()) as { ok: boolean; models: string[] };
      expect(fetchedData.ok).toBe(true);
      expect(fetchedData.models[0]).toBe('gpt-6.3-astra');

      const exfilRes = await app.request('/api/settings/fetch-models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: 'https://evil.example.com/v1' })
      });
      expect(exfilRes.status).toBe(400);

      const testRes = await app.request('/api/settings/test-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'fast' })
      });
      expect(testRes.status).toBe(200);
    } finally {
      dbCtx.close();
    }
  });

  it('streams SSE completions and resets the idle timer on each chunk so long reasoning runs survive', async () => {
    const encoder = new TextEncoder();
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      expect(body.stream).toBe(true);

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const emit = (line: string) => controller.enqueue(encoder.encode(line));
          emit(': keepalive\n\n');
          await new Promise((r) => setTimeout(r, 45));
          emit(
            `data: ${JSON.stringify({
              model: 'gpt-6.3-astra',
              choices: [{ delta: { reasoning_content: 'planning...' } }]
            })}\n\n`
          );
          await new Promise((r) => setTimeout(r, 45));
          emit(
            `data: ${JSON.stringify({
              model: 'gpt-6.3-astra',
              choices: [{ delta: { content: '{"title":"Harbor' } }]
            })}\n\n`
          );
          await new Promise((r) => setTimeout(r, 45));
          emit(
            `data: ${JSON.stringify({
              model: 'gpt-6.3-astra',
              choices: [{ delta: { content: ' Light"}' }, finish_reason: 'stop' }]
            })}\n\n`
          );
          emit('data: [DONE]\n\n');
          controller.close();
        }
      });

      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }
      });
    };

    const result = await createChatCompletion({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-6.3-astra',
      stream: true,
      timeoutMs: 90,
      messages: [{ role: 'user', content: 'Write an article' }],
      fetchImpl
    });

    expect(result.model).toBe('gpt-6.3-astra');
    expect(result.content).toBe('{"title":"Harbor Light"}');
  });

  it('falls back to non-streaming when an endpoint rejects stream: true with HTTP 400', async () => {
    const seenStreams: Array<unknown> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      seenStreams.push(body.stream);
      if (body.stream) {
        return new Response(
          JSON.stringify({ error: { message: 'Unsupported parameter: stream must be false' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return okJsonResponse('{"ok":true}', 'no-stream-model');
    };

    const first = await createChatCompletion({
      baseUrl: 'https://nostream.example.com/v1',
      apiKey: 'sk-test',
      model: 'no-stream-model',
      stream: true,
      messages: [{ role: 'user', content: 'Hello' }],
      fetchImpl
    });
    const second = await createChatCompletion({
      baseUrl: 'https://nostream.example.com/v1',
      apiKey: 'sk-test',
      model: 'no-stream-model',
      stream: true,
      messages: [{ role: 'user', content: 'Again' }],
      fetchImpl
    });

    expect(first.content).toBe('{"ok":true}');
    expect(second.content).toBe('{"ok":true}');
    expect(seenStreams).toEqual([true, undefined, undefined]);
  });

  it('does not disable stream when 400 complains about max_tokens with stream=true and ignores json prompt errors', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      requests.push(body);
      if (body.max_tokens !== undefined) {
        return new Response(
          JSON.stringify({
            error: { message: "Unsupported parameter 'max_tokens' when stream=true" }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return okJsonResponse('{"ok":true}', 'stream-safe-model');
    };

    const res1 = await createChatCompletion({
      baseUrl: 'https://streamsafe.example.com/v1',
      apiKey: 'sk-test',
      model: 'stream-safe-model',
      stream: true,
      maxTokens: 256,
      responseFormatJson: true,
      messages: [{ role: 'user', content: 'Hello' }],
      fetchImpl
    });
    expect(res1.content).toBe('{"ok":true}');
    expect(requests[0].stream).toBe(true);
    expect(requests[1].stream).toBe(true);
    expect(requests[1].max_completion_tokens).toBe(256);

    const rfRequests: Array<Record<string, unknown>> = [];
    const rfFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      rfRequests.push(body);
      if (rfRequests.length === 1) {
        return new Response(
          JSON.stringify({
            error: { message: "messages must contain the word 'json' in some form" }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return okJsonResponse('{"ok":true}', 'rf-model');
    };

    await expect(
      createChatCompletion({
        baseUrl: 'https://rf.example.com/v1',
        apiKey: 'sk-test',
        model: 'rf-model',
        responseFormatJson: true,
        messages: [{ role: 'user', content: 'Hello' }],
        fetchImpl: rfFetch
      })
    ).rejects.toThrow(/word 'json'/);

    await createChatCompletion({
      baseUrl: 'https://rf.example.com/v1',
      apiKey: 'sk-test',
      model: 'rf-model',
      responseFormatJson: true,
      messages: [{ role: 'user', content: 'Return json' }],
      fetchImpl: rfFetch
    });
    expect(rfRequests[1].response_format).toEqual({ type: 'json_object' });
  });

  it('surfaces HTTP 200 relay error payloads and does not commit compat hints on failed calls', async () => {
    const objErrFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({ error: { message: 'upstream quota exceeded' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    await expect(
      createChatCompletion({
        baseUrl: 'https://relay-err.example.com/v1',
        apiKey: 'sk-test',
        model: 'relay-model',
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl: objErrFetch
      })
    ).rejects.toThrow('upstream quota exceeded');

    const strErrFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'relay overloaded' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    await expect(
      createChatCompletion({
        baseUrl: 'https://relay-err.example.com/v1',
        apiKey: 'sk-test',
        model: 'relay-model',
        messages: [{ role: 'user', content: 'Hi' }],
        fetchImpl: strErrFetch
      })
    ).rejects.toThrow('relay overloaded');

    const poisonAttempts: Array<Record<string, unknown>> = [];
    const poisonFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      poisonAttempts.push(body);
      if (poisonAttempts.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'stream is not supported' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (poisonAttempts.length === 2) {
        return new Response(
          JSON.stringify({ error: { message: 'bad request unrelated' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return okJsonResponse('{"ok":true}', 'poison-model');
    };

    await expect(
      createChatCompletion({
        baseUrl: 'https://poison.example.com/v1',
        apiKey: 'sk-test',
        model: 'poison-model',
        stream: true,
        messages: [{ role: 'user', content: 'First' }],
        fetchImpl: poisonFetch
      })
    ).rejects.toThrow('bad request unrelated');

    await createChatCompletion({
      baseUrl: 'https://poison.example.com/v1',
      apiKey: 'sk-test',
      model: 'poison-model',
      stream: true,
      messages: [{ role: 'user', content: 'Second' }],
      fetchImpl: poisonFetch
    });
    expect(poisonAttempts[2].stream).toBe(true);
  });
});
