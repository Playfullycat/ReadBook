import { Hono } from 'hono';
import {
  analyzeSentenceSchema,
  critiqueChunksSchema,
  phraseLookupSchema,
  saveUserChunksSchema,
  switchChunkSourceSchema
} from '@readbook/shared';
import type { AnalysisService } from '../services/analysis.service.js';

export function createAnalysisRoutes(analysisService: AnalysisService): Hono {
  const app = new Hono();

  app.post('/sentence/:sentenceId', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = analyzeSentenceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '分析参数无效' }, 400);
    }

    try {
      const result = await analysisService.analyzeSentenceOnDemand(
        c.req.param('sentenceId'),
        parsed.data.mode,
        parsed.data.force
      );
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '单句分析失败';
      const status = message.includes('不存在') ? 404 : 400;
      return c.json({ error: message }, status);
    }
  });

  app.put('/sentence/:sentenceId/user-chunks', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = saveUserChunksSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '切分边界参数无效' }, 400);
    }

    try {
      const sentence = analysisService.saveUserChunks(
        c.req.param('sentenceId'),
        parsed.data.splitIndices
      );
      return c.json({ sentence });
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存手动切分失败';
      return c.json({ error: message }, message.includes('不存在') ? 404 : 400);
    }
  });

  app.put('/sentence/:sentenceId/chunk-source', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = switchChunkSourceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '切分来源参数无效' }, 400);
    }

    try {
      const sentence = analysisService.switchChunkSource(
        c.req.param('sentenceId'),
        parsed.data.source,
        parsed.data.resetUser
      );
      return c.json({ sentence });
    } catch (err) {
      const message = err instanceof Error ? err.message : '切换切分来源失败';
      return c.json({ error: message }, message.includes('不存在') ? 404 : 400);
    }
  });

  app.post('/sentence/:sentenceId/critique-chunks', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = critiqueChunksSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '点评参数无效' }, 400);
    }

    try {
      const result = await analysisService.critiqueUserChunks(
        c.req.param('sentenceId'),
        parsed.data.splitIndices
      );
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '意群点评失败';
      return c.json({ error: message }, message.includes('不存在') ? 404 : 400);
    }
  });

  app.post('/lookup', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = phraseLookupSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '查询参数无效' }, 400);
    }

    try {
      const result = await analysisService.lookupPhraseOrWord(parsed.data);
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '词组查询失败';
      const status = message.includes('不存在') ? 404 : 400;
      return c.json({ error: message }, status);
    }
  });

  return app;
}
