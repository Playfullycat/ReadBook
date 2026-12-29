import { Hono } from 'hono';
import {
  completeTrainingSessionSchema,
  evaluateSlashPracticeSchema,
  splitIndicesToChunks
} from '@readbook/shared';
import type { TrainingService } from '../services/training.service.js';
import { evaluateChunkSplits } from '../lib/chunk-critique.js';

export function createTrainingRoutes(trainingService: TrainingService): Hono {
  const app = new Hono();

  app.get('/overview', (c) => {
    return c.json(trainingService.getDailyOverview());
  });

  app.get('/pre-reading/:bookId/:chapterIndex', async (c) => {
    const bookId = c.req.param('bookId');
    const rawIndex = c.req.param('chapterIndex');
    if (!/^\d+$/.test(rawIndex)) {
      return c.json({ error: '无效的章节编号' }, 400);
    }
    const chapterIndex = Number(rawIndex);

    const durationRaw = Number.parseInt(c.req.query('duration') || '3', 10);
    const durationMinutes = [2, 3, 5].includes(durationRaw) ? durationRaw : 3;

    try {
      const plan = await trainingService.buildPreReadingWorkout(
        bookId,
        chapterIndex,
        durationMinutes
      );
      return c.json({ plan });
    } catch (err) {
      const message = err instanceof Error ? err.message : '生成阅读前热身失败';
      return c.json({ error: message }, message.includes('不存在') ? 404 : 400);
    }
  });

  app.post('/pre-reading/:bookId/:chapterIndex/skip', (c) => {
    const bookId = c.req.param('bookId');
    const rawIndex = c.req.param('chapterIndex');
    if (!/^\d+$/.test(rawIndex)) {
      return c.json({ error: '无效的章节编号' }, 400);
    }
    const chapterIndex = Number(rawIndex);
    const ok = trainingService.markPreReadingSkipped(bookId, chapterIndex);
    if (!ok) return c.json({ error: '章节不存在' }, 404);
    return c.json({ ok: true });
  });

  app.post('/daily/plan', async (c) => {
    const rawBody = await c.req.json().catch(() => null);
    const body =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? (rawBody as { useAiPassage?: unknown; durationMinutes?: unknown })
        : {};

    try {
      const plan = await trainingService.buildDailyWorkout({
        useAiPassage: Boolean(body.useAiPassage),
        durationMinutes:
          body.durationMinutes === 3 || body.durationMinutes === 5 ? body.durationMinutes : 4
      });
      return c.json({ plan });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : '生成每日训练计划失败' },
        400
      );
    }
  });

  app.post('/evaluate-slash', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = evaluateSlashPracticeSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '切分评分参数无效' }, 400);
    }

    const userChunks = splitIndicesToChunks(parsed.data.tokens.length, parsed.data.userSplits);
    const evaluation = evaluateChunkSplits({
      tokens: parsed.data.tokens,
      userChunks,
      aiChunks: parsed.data.aiChunks,
      phrases: parsed.data.phrases
    });

    return c.json({ evaluation });
  });

  app.post('/complete', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = completeTrainingSessionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '训练记录参数无效' }, 400);
    }

    const result = trainingService.completeSession(parsed.data);
    return c.json(result, 201);
  });

  return app;
}
