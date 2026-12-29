import { Hono } from 'hono';
import {
  fishVoiceListRequestSchema,
  ttsPrefetchChapterSchema,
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
      return c.json(
        {
          ok: false,
          provider:
            body &&
            typeof body === 'object' &&
            typeof (body as { provider?: unknown }).provider === 'string'
              ? (body as { provider: string }).provider
              : 'browser',
          latencyMs: 0,
          error: parsed.error.issues[0]?.message || 'TTS 测试参数无效'
        },
        400
      );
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

  app.get('/chapter-status', (c) => {
    const bookId = c.req.query('bookId')?.trim() ?? '';
    const rawChapterIndex = c.req.query('chapterIndex')?.trim();
    if (!bookId || !rawChapterIndex || !/^\d+$/.test(rawChapterIndex)) {
      return c.json({ error: '缺少有效的 bookId 或 chapterIndex 参数' }, 400);
    }
    const parsed = ttsPrefetchChapterSchema.safeParse({
      bookId,
      chapterIndex: Number(rawChapterIndex)
    });
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '章节状态参数无效' }, 400);
    }

    try {
      return c.json(ttsService.getChapterTtsStatus(parsed.data.bookId, parsed.data.chapterIndex));
    } catch (err) {
      const message = err instanceof Error ? err.message : '获取章节语音缓存状态失败';
      return c.json({ error: message }, message.includes('不存在') ? 404 : 400);
    }
  });

  app.post('/prefetch-chapter', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ttsPrefetchChapterSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '章节预合成参数无效' }, 400);
    }

    try {
      const job = ttsService.startChapterPrefetch(parsed.data.bookId, parsed.data.chapterIndex);
      return c.json({ job });
    } catch (err) {
      const message = err instanceof Error ? err.message : '启动章节语音预合成失败';
      return c.json({ error: message }, message.includes('不存在') ? 404 : 400);
    }
  });

  app.get('/prefetch-jobs/:jobId', (c) => {
    const job = ttsService.getPrefetchJob(c.req.param('jobId'));
    if (!job) {
      return c.json({ error: '预合成任务不存在' }, 404);
    }
    return c.json({ job });
  });

  app.post('/prefetch-jobs/:jobId/cancel', (c) => {
    const job = ttsService.cancelPrefetchJob(c.req.param('jobId'));
    if (!job) {
      return c.json({ error: '预合成任务不存在' }, 404);
    }
    return c.json({ job });
  });

  return app;
}
