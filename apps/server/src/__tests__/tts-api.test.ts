import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createApp, createAppWithServices } from '../app.js';
import { buildOpenAiSpeechUrl, renderTtsTemplate } from '../lib/tts-client.js';

function createTestEnv(fetchImpl?: typeof fetch) {
  const config = loadConfig({
    dbPath: ':memory:',
    envAuthPassword: null
  });
  const dbCtx = createDatabase(':memory:');
  const app = createApp({ config, dbCtx, fetchImpl });
  return { config, dbCtx, app };
}

describe('TTS Settings, Synthesis Proxy & Cache APIs', () => {
  it('normalizes OpenAI speech endpoints and safely renders URL/JSON/Header templates', () => {
    expect(buildOpenAiSpeechUrl('https://api.openai.com/v1')).toBe(
      'https://api.openai.com/v1/audio/speech'
    );
    expect(buildOpenAiSpeechUrl('https://api.openai.com/v1/')).toBe(
      'https://api.openai.com/v1/audio/speech'
    );
    expect(buildOpenAiSpeechUrl('https://relay.example.com/v1/audio/speech')).toBe(
      'https://relay.example.com/v1/audio/speech'
    );

    const renderedUrl = renderTtsTemplate(
      'https://tts.example.com/speak?text={{text}}&voice={{voice}}&lang={{lang}}',
      { text: 'meeting group & co', voice: 'en-GB-SoniaNeural', lang: 'en-GB' },
      'url'
    );
    expect(renderedUrl).toBe(
      'https://tts.example.com/speak?text=meeting%20group%20%26%20co&voice=en-GB-SoniaNeural&lang=en-GB'
    );

    const renderedJson = renderTtsTemplate(
      '{"text": "{{text}}", "speed": {{speed}}, "voice": "{{voice}}"}',
      { text: 'She said "move forward"\nnow.', speed: 1.05, voice: 'nova' },
      'json'
    );
    expect(JSON.parse(renderedJson)).toEqual({
      text: 'She said "move forward"\nnow.',
      speed: 1.05,
      voice: 'nova'
    });
  });

  it('encrypts TTS API key at rest in SQLite and never returns plaintext', async () => {
    const { app, dbCtx } = createTestEnv();
    try {
      const initialRes = await app.request('/api/settings');
      const initial = await initialRes.json();
      expect(initial.tts.provider).toBe('browser');
      expect(initial.tts.accent).toBe('en-US');
      expect(initial.tts.hasApiKey).toBe(false);

      const putRes = await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai_compatible',
          accent: 'en-GB',
          speed: 1.05,
          browserVoiceName: '',
          browserPitch: 1.0,
          baseUrl: 'https://tts.example.com/v1',
          apiKey: 'sk-tts-secret-55667788',
          reuseAiCredentials: false,
          model: 'gpt-4o-mini-tts',
          voice: 'fable',
          responseFormat: 'mp3',
          instructions: 'Speak in clear British English.',
          customMethod: 'POST',
          customApiKeyHeader: 'Authorization',
          customHeaders: '',
          customBodyTemplate: '',
          fallbackToBrowser: true
        })
      });
      expect(putRes.status).toBe(200);
      const updated = await putRes.json();
      expect(updated.tts.provider).toBe('openai_compatible');
      expect(updated.tts.accent).toBe('en-GB');
      expect(updated.tts.voice).toBe('fable');
      expect(updated.tts.hasApiKey).toBe(true);
      expect(updated.tts.apiKeyMasked).toBe('sk-t••••7788');
      expect(JSON.stringify(updated)).not.toContain('sk-tts-secret-55667788');

      // Verify encrypted in SQLite
      const rawRow = dbCtx.db
        .prepare("SELECT value, encrypted FROM settings WHERE key = 'tts.apiKey'")
        .get() as { value: string; encrypted: number };
      expect(rawRow.encrypted).toBe(1);
      expect(rawRow.value).toMatch(/^v1:/);
      expect(rawRow.value).not.toContain('sk-tts-secret-55667788');

      // Saving again without apiKey preserves existing encrypted key
      const updateVoiceRes = await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...updated.tts,
          voice: 'nova'
        })
      });
      expect(updateVoiceRes.status).toBe(200);
      const preserved = await updateVoiceRes.json();
      expect(preserved.tts.hasApiKey).toBe(true);
      expect(preserved.tts.voice).toBe('nova');

      // Clear key explicitly
      const clearRes = await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...preserved.tts,
          clearApiKey: true
        })
      });
      expect(clearRes.status).toBe(200);
      const cleared = await clearRes.json();
      expect(cleared.tts.hasApiKey).toBe(false);
    } finally {
      dbCtx.close();
    }
  });

  it('proxies OpenAI-compatible TTS, caches repeated utterances, and supports cache clear', async () => {
    let upstreamCalls = 0;
    const fakeMp3 = Buffer.from('ID3-fake-mp3-audio-payload');

    const mockFetch: typeof fetch = async (input, init) => {
      upstreamCalls += 1;
      expect(String(input)).toBe('https://api.openai.com/v1/audio/speech');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer sk-tts-live-1234');
      const parsedBody = JSON.parse(String(init?.body));
      expect(parsedBody).toEqual({
        model: 'gpt-4o-mini-tts',
        input: 'meeting group',
        voice: 'nova',
        response_format: 'mp3',
        speed: 1,
        instructions: 'Natural American English'
      });

      return new Response(fakeMp3, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' }
      });
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai_compatible',
          accent: 'en-US',
          speed: 0.95,
          browserVoiceName: '',
          browserPitch: 1.0,
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-tts-live-1234',
          reuseAiCredentials: false,
          model: 'gpt-4o-mini-tts',
          voice: 'nova',
          responseFormat: 'mp3',
          instructions: 'Natural American English',
          customMethod: 'POST',
          customApiKeyHeader: 'Authorization',
          customHeaders: '',
          customBodyTemplate: '',
          fallbackToBrowser: true
        })
      });

      // First call -> MISS
      const first = await app.request('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'meeting group' })
      });
      expect(first.status).toBe(200);
      expect(first.headers.get('content-type')).toBe('audio/mpeg');
      expect(first.headers.get('x-tts-cache')).toBe('MISS');
      expect(Buffer.from(await first.arrayBuffer()).toString()).toBe('ID3-fake-mp3-audio-payload');
      expect(upstreamCalls).toBe(1);

      // Second identical call -> HIT (no upstream call)
      const second = await app.request('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'meeting   group' })
      });
      expect(second.status).toBe(200);
      expect(second.headers.get('x-tts-cache')).toBe('HIT');
      expect(upstreamCalls).toBe(1);

      // Cache stats & clear
      const statsRes = await app.request('/api/tts/cache');
      const stats = await statsRes.json();
      expect(stats.fileCount).toBe(1);
      expect(stats.totalBytes).toBe(fakeMp3.byteLength);

      const clearRes = await app.request('/api/tts/cache', { method: 'DELETE' });
      const cleared = await clearRes.json();
      expect(cleared.clearedFiles).toBe(1);

      const statsAfter = await (await app.request('/api/tts/cache')).json();
      expect(statsAfter.fileCount).toBe(0);
    } finally {
      dbCtx.close();
    }
  });

  it('reuses AI baseUrl and encrypted AI apiKey when reuseAiCredentials is enabled', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://relay.aihub.test/v1/audio/speech');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer sk-shared-ai-key-9999');
      return new Response(Buffer.from('fake-audio'), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' }
      });
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      await app.request('/api/settings/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://relay.aihub.test/v1',
          apiKey: 'sk-shared-ai-key-9999',
          fastModel: 'gpt-4o-mini',
          strongModel: 'gpt-4o',
          timeoutMs: 30000,
          concurrency: 3
        })
      });

      await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai_compatible',
          accent: 'en-US',
          speed: 1.0,
          browserVoiceName: '',
          browserPitch: 1.0,
          baseUrl: '',
          reuseAiCredentials: true,
          model: 'tts-1',
          voice: 'alloy',
          responseFormat: 'mp3',
          instructions: '',
          customMethod: 'POST',
          customApiKeyHeader: 'Authorization',
          customHeaders: '',
          customBodyTemplate: '',
          fallbackToBrowser: true
        })
      });

      const res = await app.request('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'move forward with the plan' })
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('audio/mpeg');
    } finally {
      dbCtx.close();
    }
  });

  it('supports custom HTTP TTS endpoints (custom auth header, URL placeholders, base64 JSON) and POST /api/tts/test', async () => {
    const rawWav = Buffer.from('RIFF-custom-tts-wav-audio');
    const mockFetch: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://api.elevenlabs.io/v1/text-to-speech/voice-abc');
      expect(init?.method).toBe('POST');
      const headers = init?.headers as Record<string, string>;
      expect(headers['xi-api-key']).toBe('el-secret-key');
      expect(headers.Accept).toBe('audio/mpeg');
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        text: 'Hello "world"',
        model_id: 'eleven_multilingual_v2'
      });

      // Simulate a custom endpoint returning JSON with base64 audio
      return new Response(
        JSON.stringify({
          audio: `data:audio/wav;base64,${rawWav.toString('base64')}`
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }
      );
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      const testRes = await app.request('/api/tts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'Hello "world"',
          provider: 'custom_http',
          baseUrl: 'https://api.elevenlabs.io/v1/text-to-speech/{{voice}}',
          apiKey: 'el-secret-key',
          model: 'eleven_multilingual_v2',
          voice: 'voice-abc',
          customMethod: 'POST',
          customApiKeyHeader: 'xi-api-key',
          customHeaders: '{"Accept": "audio/mpeg"}',
          customBodyTemplate: '{"text": "{{text}}", "model_id": "{{model}}"}'
        })
      });
      expect(testRes.status).toBe(200);
      const data = await testRes.json();
      expect(data.ok).toBe(true);
      expect(data.contentType).toBe('audio/wav');
      expect(data.byteLength).toBe(rawWav.byteLength);
      expect(Buffer.from(data.audioBase64, 'base64').toString()).toBe('RIFF-custom-tts-wav-audio');
    } finally {
      dbCtx.close();
    }
  });

  it('supports Fish Audio v1 TTS preset with model header, prosody speed, and optional empty reference_id', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://api.fish.audio/v1/tts');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer fish-live-token');
      expect(headers.model).toBe('s2.1-pro');
      capturedBodies.push(JSON.parse(String(init?.body)));
      return new Response(Buffer.from('ID3-fish-audio-mp3'), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' }
      });
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      // With explicit reference_id
      const res1 = await app.request('/api/tts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'The meeting group moved forward.',
          provider: 'custom_http',
          baseUrl: 'https://api.fish.audio/v1/tts',
          apiKey: 'fish-live-token',
          model: 's2.1-pro',
          voice: '933563129e564b19a115bedd57b7406a',
          speed: 1.05,
          responseFormat: 'mp3',
          customMethod: 'POST',
          customApiKeyHeader: 'Authorization',
          customHeaders: '{"model": "{{model}}"}',
          customBodyTemplate:
            '{"text": "{{text}}", "reference_id": "{{voice}}", "format": "{{format}}", "latency": "balanced", "prosody": {"speed": {{speed}}}}'
        })
      });
      expect(res1.status).toBe(200);
      expect(capturedBodies[0]).toEqual({
        text: 'The meeting group moved forward.',
        reference_id: '933563129e564b19a115bedd57b7406a',
        format: 'mp3',
        latency: 'balanced',
        prosody: { speed: 1 }
      });

      // With empty voice -> reference_id automatically stripped so Fish Audio uses default voice
      const res2 = await app.request('/api/tts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'Default voice test.',
          provider: 'custom_http',
          baseUrl: 'https://api.fish.audio/v1/tts',
          apiKey: 'fish-live-token',
          model: 's2.1-pro',
          voice: '',
          speed: 0.95,
          responseFormat: 'mp3',
          customMethod: 'POST',
          customApiKeyHeader: 'Authorization',
          customHeaders: '{"model": "{{model}}"}',
          customBodyTemplate:
            '{"text": "{{text}}", "reference_id": "{{voice}}", "format": "{{format}}", "latency": "balanced", "prosody": {"speed": {{speed}}}}'
        })
      });
      expect(res2.status).toBe(200);
      expect(capturedBodies[1]).toEqual({
        text: 'Default voice test.',
        format: 'mp3',
        latency: 'balanced',
        prosody: { speed: 1 }
      });
    } finally {
      dbCtx.close();
    }
  });

  it('synthesizes via native Fish Audio engine with independent encrypted key, keeping OpenAI config intact', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        headers: init?.headers as Record<string, string>,
        body: JSON.parse(String(init?.body))
      });
      return new Response(Buffer.from('ID3-native-fish'), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' }
      });
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      const putRes = await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'fish_audio',
          accent: 'en-US',
          speed: 1.1,
          fishApiKey: 'fish-secret-abcdef123456',
          fishModel: 's3-pro',
          fishVoiceId: '933563129e564b19a115bedd57b7406a',
          fishVoiceLabel: 'Narrator Emma',
          fishLatency: 'balanced',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-openai-should-stay',
          model: 'tts-1',
          voice: 'nova',
          responseFormat: 'mp3'
        })
      });
      expect(putRes.status).toBe(200);
      const saved = await putRes.json();
      expect(saved.tts.provider).toBe('fish_audio');
      expect(saved.tts.hasFishApiKey).toBe(true);
      expect(saved.tts.hasApiKey).toBe(true);
      expect(saved.tts.fishVoiceLabel).toBe('Narrator Emma');
      expect(JSON.stringify(saved)).not.toContain('fish-secret-abcdef123456');

      const fishRow = dbCtx.db
        .prepare("SELECT value, encrypted FROM settings WHERE key = 'tts.fishApiKey'")
        .get() as { value: string; encrypted: number };
      expect(fishRow.encrypted).toBe(1);

      const speakRes = await app.request('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hello chunk reader.' })
      });
      expect(speakRes.status).toBe(200);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe('https://api.fish.audio/v1/tts');
      expect(calls[0].headers.Authorization).toBe('Bearer fish-secret-abcdef123456');
      expect(calls[0].headers.model).toBe('s3-pro');
      expect(calls[0].body).toMatchObject({
        text: 'Hello chunk reader.',
        reference_id: '933563129e564b19a115bedd57b7406a',
        format: 'mp3',
        latency: 'balanced',
        prosody: { speed: 1, volume: 0 }
      });

      // Voice override on speak maps onto fishVoiceId for Fish provider
      await app.request('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hello chunk reader.', voice: 'ffffffffffffffffffffffffffffffff' })
      });
      expect(calls[1].body.reference_id).toBe('ffffffffffffffffffffffffffffffff');
    } finally {
      dbCtx.close();
    }
  });

  it('maps Fish Audio auth/balance errors to friendly messages', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ message: 'Insufficient balance' }), {
        status: 402,
        headers: { 'Content-Type': 'application/json' }
      });
    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      const res = await app.request('/api/tts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'hi', provider: 'fish_audio', fishApiKey: 'k' })
      });
      expect(res.status).toBe(502);
      const data = await res.json();
      expect(data.ok).toBe(false);
      expect(data.error).toContain('余额不足');

      const noKey = await app.request('/api/tts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'hi', provider: 'fish_audio' })
      });
      expect((await noKey.json()).error).toContain('Fish Audio API Key');
    } finally {
      dbCtx.close();
    }
  });

  it('lists Fish Audio voices (discover & mine) through server proxy', async () => {
    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      seenUrls.push(String(input));
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer fish-list-key');
      return new Response(
        JSON.stringify({
          total: 2,
          items: [
            {
              _id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              type: 'tts',
              title: 'Calm British Narrator',
              description: 'Warm audiobook voice',
              cover_image: 'coverimage/aaaa',
              tags: ['male', 'british'],
              languages: ['en'],
              like_count: 1200,
              task_count: 50000,
              samples: [{ audio: 'https://cdn.fish.audio/sample.mp3', text: 'Hello there' }],
              author: { nickname: 'fishfan' }
            },
            { _id: 'bbbb', type: 'svc', title: 'Singing model' }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      const res = await app.request('/api/tts/fish/voices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'fish-list-key', query: 'narrator' })
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.items).toHaveLength(1);
      expect(data.items[0]).toMatchObject({
        id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        title: 'Calm British Narrator',
        authorName: 'fishfan',
        likeCount: 1200,
        sampleAudioUrl: 'https://cdn.fish.audio/sample.mp3',
        coverUrl: 'https://public-platform.r2.fish.audio/coverimage/aaaa'
      });
      const discoverUrl = new URL(seenUrls[0]);
      expect(discoverUrl.origin + discoverUrl.pathname).toBe('https://api.fish.audio/model');
      expect(discoverUrl.searchParams.get('title')).toBe('narrator');
      expect(discoverUrl.searchParams.get('language')).toBe('en');
      expect(discoverUrl.searchParams.get('sort_by')).toBe('score');

      await app.request('/api/tts/fish/voices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'fish-list-key', self: true })
      });
      const mineUrl = new URL(seenUrls[1]);
      expect(mineUrl.searchParams.get('self')).toBe('true');
      expect(mineUrl.searchParams.get('language')).toBeNull();
    } finally {
      dbCtx.close();
    }
  });

  it('synthesizes remote TTS at 1.0x and shares the same cache entry across different playback speeds', async () => {
    const receivedSpeeds: number[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { speed: number };
      receivedSpeeds.push(body.speed);
      return new Response(Buffer.from('ID3-constant-speed-mp3'), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' }
      });
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai_compatible',
          accent: 'en-US',
          speed: 0.85,
          baseUrl: 'https://tts.example.com/v1',
          apiKey: 'sk-speed-test',
          model: 'tts-1',
          voice: 'nova',
          responseFormat: 'mp3'
        })
      });

      const slow = await app.request('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'The train departed early.', speed: 0.75 })
      });
      expect(slow.status).toBe(200);
      expect(slow.headers.get('x-tts-cache')).toBe('MISS');

      const fast = await app.request('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'The train departed early.', speed: 1.25 })
      });
      expect(fast.status).toBe(200);
      expect(fast.headers.get('x-tts-cache')).toBe('HIT');
      expect(receivedSpeeds).toEqual([1]);
    } finally {
      dbCtx.close();
    }
  });

  it('reports chapter TTS status, skips cached sentences, runs prefetch at concurrency 2, surfaces failures, and cancels cleanly', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const synthesizedTexts: string[] = [];
    let gateResolvers: Array<() => void> = [];
    let onTwoBlocked: (() => void) | null = null;
    let blockUpstream = false;
    let failUpstream = false;

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { input: string };
      if (failUpstream) {
        return new Response('Upstream unavailable', { status: 503 });
      }
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      synthesizedTexts.push(body.input);

      if (blockUpstream) {
        await new Promise<void>((resolve) => {
          gateResolvers.push(resolve);
          if (gateResolvers.length === 2) {
            onTwoBlocked?.();
          }
        });
      } else {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }

      inFlight -= 1;
      return new Response(Buffer.from(`ID3-${body.input}`), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' }
      });
    };

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({ config, dbCtx, fetchImpl: mockFetch });

    try {
      const importRes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Prefetch Test Book',
          content: [
            'First sentence is ready. Second sentence waits. Third sentence follows.',
            'Fourth sentence arrives. Fifth sentence finishes. First sentence is ready.'
          ].join('\n\n')
        })
      });
      expect(importRes.status).toBe(201);
      const created = await importRes.json();
      const bookId = created.book.id as string;

      const browserStatusRes = await app.request(
        `/api/tts/chapter-status?bookId=${encodeURIComponent(bookId)}&chapterIndex=0`
      );
      expect(browserStatusRes.status).toBe(200);
      const browserStatus = await browserStatusRes.json();
      expect(browserStatus.supported).toBe(false);
      expect(browserStatus.totalSentences).toBe(5);
      expect(browserStatus.cachedSentences).toBe(0);

      await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai_compatible',
          accent: 'en-US',
          speed: 1.0,
          baseUrl: 'https://tts.example.com/v1',
          apiKey: 'sk-prefetch-key',
          model: 'tts-1',
          voice: 'nova',
          responseFormat: 'mp3'
        })
      });

      const warmRes = await app.request('/api/tts/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'First sentence is ready.' })
      });
      expect(warmRes.status).toBe(200);
      expect(synthesizedTexts).toEqual(['First sentence is ready.']);

      const statusBeforeRes = await app.request(
        `/api/tts/chapter-status?bookId=${encodeURIComponent(bookId)}&chapterIndex=0`
      );
      const statusBefore = await statusBeforeRes.json();
      expect(statusBefore).toMatchObject({
        supported: true,
        totalSentences: 5,
        cachedSentences: 1,
        missingSentences: 4,
        activeJob: null
      });

      const startRes1 = await app.request('/api/tts/prefetch-chapter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookId, chapterIndex: 0 })
      });
      expect(startRes1.status).toBe(200);
      const { job: job1 } = await startRes1.json();
      expect(job1.status).toBe('running');
      expect(job1.cachedAtStart).toBe(1);
      expect(job1.totalSentences).toBe(5);

      const startRes2 = await app.request('/api/tts/prefetch-chapter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookId, chapterIndex: 0 })
      });
      const { job: job2 } = await startRes2.json();
      expect(job2.id).toBe(job1.id);

      await services.ttsService.waitForPrefetchIdle();

      const finalJobRes = await app.request(`/api/tts/prefetch-jobs/${job1.id}`);
      expect(finalJobRes.status).toBe(200);
      const { job: finalJob } = await finalJobRes.json();
      expect(finalJob.status).toBe('done');
      expect(finalJob.completedSentences).toBe(5);
      expect(finalJob.failedSentences).toBe(0);
      expect(maxInFlight).toBe(2);
      expect(synthesizedTexts).toHaveLength(5);

      const statusAfterRes = await app.request(
        `/api/tts/chapter-status?bookId=${encodeURIComponent(bookId)}&chapterIndex=0`
      );
      const statusAfter = await statusAfterRes.json();
      expect(statusAfter.cachedSentences).toBe(5);
      expect(statusAfter.missingSentences).toBe(0);

      const alreadyCachedRes = await app.request('/api/tts/prefetch-chapter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookId, chapterIndex: 0 })
      });
      const { job: instantJob } = await alreadyCachedRes.json();
      expect(instantJob.status).toBe('done');
      expect(instantJob.cachedAtStart).toBe(5);
      expect(synthesizedTexts).toHaveLength(5);

      await app.request('/api/tts/cache', { method: 'DELETE' });
      synthesizedTexts.length = 0;
      gateResolvers = [];
      blockUpstream = true;
      const twoBlocked = new Promise<void>((resolve) => {
        onTwoBlocked = resolve;
      });

      const cancelStartRes = await app.request('/api/tts/prefetch-chapter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookId, chapterIndex: 0 })
      });
      const { job: cancelTarget } = await cancelStartRes.json();
      expect(cancelTarget.status).toBe('running');

      await twoBlocked;

      const cancelRes = await app.request(`/api/tts/prefetch-jobs/${cancelTarget.id}/cancel`, {
        method: 'POST'
      });
      expect(cancelRes.status).toBe(200);
      const { job: cancelledJob } = await cancelRes.json();
      expect(cancelledJob.status).toBe('cancelled');

      for (const release of gateResolvers) release();
      await services.ttsService.waitForPrefetchIdle();

      expect(synthesizedTexts.length).toBeLessThanOrEqual(2);
      const afterCancelRes = await app.request(`/api/tts/prefetch-jobs/${cancelTarget.id}`);
      const { job: afterCancel } = await afterCancelRes.json();
      expect(afterCancel.status).toBe('cancelled');

      await app.request('/api/tts/cache', { method: 'DELETE' });
      blockUpstream = false;
      failUpstream = true;

      const failStartRes = await app.request('/api/tts/prefetch-chapter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookId, chapterIndex: 0 })
      });
      const { job: failedTarget } = await failStartRes.json();
      await services.ttsService.waitForPrefetchIdle();

      const statusFailedRes = await app.request(
        `/api/tts/chapter-status?bookId=${encodeURIComponent(bookId)}&chapterIndex=0`
      );
      const statusFailed = await statusFailedRes.json();
      expect(statusFailed.activeJob?.id).toBe(failedTarget.id);
      expect(statusFailed.activeJob?.status).toBe('failed');
      expect(statusFailed.activeJob?.errorMessage).toBeTruthy();

      failUpstream = false;
      const retryRes = await app.request('/api/tts/prefetch-chapter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookId, chapterIndex: 0 })
      });
      const { job: retryJob } = await retryRes.json();
      expect(retryJob.id).not.toBe(failedTarget.id);
      await services.ttsService.waitForPrefetchIdle();

      const statusRecoveredRes = await app.request(
        `/api/tts/chapter-status?bookId=${encodeURIComponent(bookId)}&chapterIndex=0`
      );
      const statusRecovered = await statusRecoveredRes.json();
      expect(statusRecovered.cachedSentences).toBe(5);
      expect(statusRecovered.activeJob).toBeNull();
    } finally {
      dbCtx.close();
    }
  });

  it('auto-prefetches chapter TTS after Studio write when autoPrefetchAfterAiWrite is enabled and honors per-request override', async () => {
    const synthesizedTexts: string[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { input: string };
      synthesizedTexts.push(body.input);
      return new Response(Buffer.from(`ID3-${body.input}`), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' }
      });
    };

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({ config, dbCtx, fetchImpl: mockFetch });

    try {
      const settingsPut = await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'openai_compatible',
          accent: 'en-US',
          speed: 0.95,
          baseUrl: 'https://tts.example.com/v1',
          apiKey: 'sk-auto-prefetch',
          model: 'tts-1',
          voice: 'nova',
          responseFormat: 'mp3',
          autoPrefetchChapter: false,
          autoPrefetchAfterAiWrite: true
        })
      });
      expect(settingsPut.status).toBe(200);
      const savedSettings = await settingsPut.json();
      expect(savedSettings.tts.autoPrefetchChapter).toBe(false);
      expect(savedSettings.tts.autoPrefetchAfterAiWrite).toBe(true);

      const webImportRes = await app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: {
            kind: 'article',
            params: {
              topic: 'Morning harbor walk',
              style: 'story',
              wordCount: 200,
              annotateChunks: false
            }
          },
          rawResponse: JSON.stringify({
            title: 'Harbor Dawn',
            description: '晨间港口短文',
            paragraphs: [
              'The quiet harbor woke beneath a pale sky. Small boats drifted past the stone pier.'
            ]
          })
        })
      });
      expect(webImportRes.status).toBe(201);
      const imported = await webImportRes.json();
      expect(imported.ttsPrefetchStarted).toBe(true);
      const bookId = imported.book.id as string;

      await services.ttsService.waitForPrefetchIdle();

      expect(synthesizedTexts).toEqual([
        'The quiet harbor woke beneath a pale sky.',
        'Small boats drifted past the stone pier.'
      ]);

      const statusRes = await app.request(
        `/api/tts/chapter-status?bookId=${encodeURIComponent(bookId)}&chapterIndex=0`
      );
      const status = await statusRes.json();
      expect(status).toMatchObject({
        supported: true,
        totalSentences: 2,
        cachedSentences: 2,
        missingSentences: 0
      });

      const suppressedRes = await app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: {
            kind: 'article',
            params: {
              topic: 'Silent library afternoon',
              style: 'story',
              wordCount: 200,
              annotateChunks: false,
              autoPrefetchTts: false
            }
          },
          rawResponse: JSON.stringify({
            title: 'Library Rain',
            description: '安静图书馆',
            paragraphs: ['Rain drummed softly against the tall library windows.']
          })
        })
      });
      expect(suppressedRes.status).toBe(201);
      const suppressed = await suppressedRes.json();
      expect(suppressed.ttsPrefetchStarted).toBe(false);
      await services.ttsService.waitForPrefetchIdle();
      expect(synthesizedTexts).toHaveLength(2);
    } finally {
      dbCtx.close();
    }
  });
});
