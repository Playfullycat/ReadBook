import { Hono } from 'hono';
import {
  fishVoiceListRequestSchema,
  ttsSpeakRequestSchema,
  ttsTestRequestSchema
} from '@readbook/shared';
import type { TtsService } from '../services/tts.service.js';

export function createTtsRoutes(ttsService: TtsService): Hono {
  const app = new Hono();

  app.post('/fish/voices', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = fishVoiceListRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '音色查询参数无效' }, 400);
    }
    try {
      return c.json(await ttsService.listFishVoices(parsed.data));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '获取音色列表失败' }, 502);
    }
  });

  app.post('/speak', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ttsSpeakRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '朗读请求参数无效' }, 400);
    }

    try {
      const result = await ttsService.speak(parsed.data);
      const bytes = new Uint8Array(result.audio);
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': result.contentType,
          'Content-Length': String(bytes.byteLength),
          'X-TTS-Cache': result.cached ? 'HIT' : 'MISS',
          'X-TTS-Latency-Ms': String(result.latencyMs),
          'Cache-Control': 'private, max-age=86400'
        }
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'TTS 合成失败';
      const status = message.includes('浏览器内置语音') ? 400 : 502;
      return c.json({ error: message }, status);
    }
  });

  app.post('/test', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = ttsTestRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'TTS 测试参数无效' }, 400);
    }

    const result = await ttsService.testConnection(parsed.data);
    return c.json(result, result.ok ? 200 : 502);
  });

  app.get('/cache', (c) => {
    return c.json(ttsService.getCacheStats());
  });

  app.delete('/cache', (c) => {
    return c.json(ttsService.clearCache());
  });

  return app;
}
