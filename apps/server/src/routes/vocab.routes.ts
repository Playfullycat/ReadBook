import { Hono } from 'hono';
import {
  createVocabItemSchema,
  reviewVocabItemSchema,
  updateVocabItemSchema,
  type VocabItemKind
} from '@readbook/shared';
import type { VocabService } from '../services/vocab.service.js';

export function createVocabRoutes(vocabService: VocabService): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    const q = c.req.query('q') || undefined;
    const kindRaw = c.req.query('kind');
    const kind: VocabItemKind | undefined =
      kindRaw === 'phrase' || kindRaw === 'chunk' || kindRaw === 'word' ? kindRaw : undefined;
    const bookId = c.req.query('bookId') || undefined;
    const dueOnly = c.req.query('dueOnly') === 'true' || c.req.query('dueOnly') === '1';
    const limitRaw = c.req.query('limit');
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;

    return c.json(vocabService.listItems({ q, kind, bookId, dueOnly, limit }));
  });

  app.post('/', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createVocabItemSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '收藏参数无效' }, 400);
    }

    const result = vocabService.createOrUpsertItem(parsed.data);
    return c.json(result, result.alreadyExisted ? 200 : 201);
  });

  app.patch('/:id', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = updateVocabItemSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '更新参数无效' }, 400);
    }

    const updated = vocabService.updateItem(c.req.param('id'), parsed.data);
    if (!updated) return c.json({ error: '词组条目不存在' }, 404);
    return c.json({ item: updated });
  });

  app.post('/:id/review', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = reviewVocabItemSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '复习评分参数无效（需为 1-4）' }, 400);
    }

    const updated = vocabService.reviewItem(c.req.param('id'), parsed.data.quality);
    if (!updated) return c.json({ error: '词组条目不存在' }, 404);
    return c.json({ item: updated, stats: vocabService.getStats() });
  });

  app.delete('/:id', (c) => {
    const ok = vocabService.deleteItem(c.req.param('id'));
    if (!ok) return c.json({ error: '词组条目不存在' }, 404);
    return c.json({ ok: true, stats: vocabService.getStats() });
  });

  return app;
}
