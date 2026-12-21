import { Hono } from 'hono';
import {
  analyzeSentenceSchema,
  chapterWebImportSchema,
  chapterWebPromptSchema,
  critiqueChunksSchema,
  phraseLookupSchema,
  saveUserChunksSchema,
  switchChunkSourceSchema,
  wordRootLookupSchema
} from '@readbook/shared';
import type { AnalysisService } from '../services/analysis.service.js';
import type { PreprocessService } from '../services/preprocess.service.js';

export function createAnalysisRoutes(
  analysisService: AnalysisService,
  preprocessService?: PreprocessService
): Hono {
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

  app.post('/word-roots', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = wordRootLookupSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '词根查询参数无效' }, 400);
    }

    try {
      const result = await analysisService.analyzeWordRoots(
        parsed.data.word,
        parsed.data.sentenceContext
      );
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '词根解析失败';
      const isClientError = message.includes('尚未配置') || message.includes('有效');
      return c.json({ error: message }, isClientError ? 400 : 502);
    }
  });

  app.post('/web-prompt', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = chapterWebPromptSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '提示词生成参数无效' }, 400);
    }

    try {
      const result = analysisService.buildChapterWebPrompt(parsed.data);
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '生成章节网页 AI 提示词失败';
      return c.json({ error: message }, message.includes('不存在') ? 404 : 400);
    }
  });

  app.post('/web-import', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = chapterWebImportSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '导入参数无效' }, 400);
    }

    try {
      const result = analysisService.importChapterWebResponse(parsed.data);
      preprocessService?.notifyChapterUpdated(
        result.bookId,
        result.chapterIndex,
        result.chapterStatus
      );
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : '导入章节网页 AI 结果失败';
      return c.json({ error: message }, message.includes('不存在') ? 404 : 400);
    }
  });

  return app;
}
