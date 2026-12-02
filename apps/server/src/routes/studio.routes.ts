import { Hono } from 'hono';
import {
  continueNovelSchema,
  createNovelSchema,
  generateArticleSchema,
  vocabAssessmentSubmitSchema
} from '@readbook/shared';
import type { StudioService } from '../services/studio.service.js';
import type { SettingsService } from '../services/settings.service.js';
import {
  scoreVocabAssessment,
  VOCAB_ASSESSMENT_ITEMS
} from '../lib/vocab-assessment.js';

export function createStudioRoutes(
  studioService: StudioService,
  settingsService: SettingsService
): Hono {
  const app = new Hono();

  app.get('/assessment/words', (c) => {
    return c.json({ items: VOCAB_ASSESSMENT_ITEMS });
  });

  app.post('/assessment/score', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = vocabAssessmentSubmitSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '测评提交数据无效' }, 400);
    }

    const result = scoreVocabAssessment(parsed.data.answers);
    let updatedProfile = settingsService.getVocabProfile();
    if (parsed.data.applyToProfile) {
      updatedProfile = settingsService.updateVocabProfile({
        ...updatedProfile,
        cefrLevel: result.recommendedCefr,
        vocabSize: result.estimatedVocabSize
      });
    }

    return c.json({ result, vocabProfile: updatedProfile });
  });

  app.get('/creations', (c) => {
    return c.json({ creations: studioService.listCreations() });
  });

  app.post('/articles', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = generateArticleSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '文章生成参数无效' }, 400);
    }

    try {
      const result = await studioService.generateArticle(parsed.data);
      return c.json(result, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : '生成文章失败' },
        400
      );
    }
  });

  app.post('/novels', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createNovelSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '小说创建参数无效' }, 400);
    }

    try {
      const result = await studioService.createNovel(parsed.data);
      return c.json(result, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : '创建连载小说失败' },
        400
      );
    }
  });

  app.post('/novels/:bookId/next-chapter', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = continueNovelSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '续写参数无效' }, 400);
    }

    try {
      const result = await studioService.continueNovelChapter(
        c.req.param('bookId'),
        parsed.data
      );
      return c.json(result, 201);
    } catch (err) {
      const message = err instanceof Error ? err.message : '续写下一章失败';
      return c.json({ error: message }, message.includes('不存在') ? 404 : 400);
    }
  });

  return app;
}
