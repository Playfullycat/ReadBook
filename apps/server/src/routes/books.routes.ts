import { Hono } from 'hono';
import {
  importTextSchema,
  preprocessModeSchema,
  preprocessScopeSchema,
  updateBookSchema,
  updateProgressSchema,
  type PreprocessJobSummary
} from '@readbook/shared';
import type { BookService } from '../services/book.service.js';
import type { PreprocessService } from '../services/preprocess.service.js';
import type { TtsService } from '../services/tts.service.js';

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export function createBooksRoutes(
  bookService: BookService,
  preprocessService?: PreprocessService,
  ttsService?: TtsService
): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    return c.json({ books: bookService.listBooks() });
  });

  app.post('/seed-sample', (c) => {
    const book = bookService.seedSampleBook();
    return c.json({ book }, 201);
  });

  app.post('/import-text', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = importTextSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '导入参数无效' }, 400);
    }

    try {
      const book = bookService.importText(parsed.data);
      let job: PreprocessJobSummary | null = null;
      if (preprocessService && parsed.data.preprocessMode !== 'none') {
        job = preprocessService.enqueueJob({
          bookId: book.id,
          mode: parsed.data.preprocessMode,
          scope: parsed.data.preprocessScope,
          firstN: parsed.data.preprocessChapterCount
        });
      }
      return c.json({ book, job }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '导入失败' }, 400);
    }
  });

  app.post('/import-file', async (c) => {
    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      return c.json({ error: '请使用 multipart/form-data 上传文件' }, 400);
    }

    const fileEntry = formData.get('file');
    if (!(fileEntry instanceof File)) {
      return c.json({ error: '未检测到上传文件' }, 400);
    }

    if (fileEntry.size === 0) {
      return c.json({ error: '上传的文件为空' }, 400);
    }

    if (fileEntry.size > MAX_UPLOAD_BYTES) {
      return c.json({ error: '文件大小超过 50MB 限制' }, 413);
    }

    const titleRaw = formData.get('title');
    const authorRaw = formData.get('author');
    const modeRaw = formData.get('preprocessMode');
    const scopeRaw = formData.get('preprocessScope');
    const firstNRaw = formData.get('preprocessChapterCount');

    const parsedMode = preprocessModeSchema.safeParse(
      typeof modeRaw === 'string' ? modeRaw : 'none'
    );
    const parsedScope = preprocessScopeSchema.safeParse(
      typeof scopeRaw === 'string' ? scopeRaw : 'all'
    );
    const firstN = Math.max(1, Number.parseInt(String(firstNRaw ?? '3'), 10) || 3);

    const arrayBuffer = await fileEntry.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    try {
      const mode = parsedMode.success ? parsedMode.data : 'none';
      const book = await bookService.importFile({
        filename: fileEntry.name,
        data: buffer,
        title: typeof titleRaw === 'string' ? titleRaw : undefined,
        author: typeof authorRaw === 'string' ? authorRaw : undefined,
        preprocessMode: mode
      });

      let job: PreprocessJobSummary | null = null;
      if (preprocessService && mode !== 'none') {
        job = preprocessService.enqueueJob({
          bookId: book.id,
          mode,
          scope: parsedScope.success ? parsedScope.data : 'all',
          firstN
        });
      }

      return c.json({ book, job }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '解析文件失败' }, 400);
    }
  });

  app.get('/:bookId', (c) => {
    const detail = bookService.getBookDetail(c.req.param('bookId'));
    if (!detail) {
      return c.json({ error: '书籍不存在' }, 404);
    }
    return c.json(detail);
  });

  app.patch('/:bookId', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = updateBookSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '更新参数无效' }, 400);
    }

    const updated = bookService.updateBook(c.req.param('bookId'), parsed.data);
    if (!updated) {
      return c.json({ error: '书籍不存在' }, 404);
    }
    return c.json(updated);
  });

  app.delete('/:bookId', (c) => {
    const bookId = c.req.param('bookId');
    preprocessService?.cancelJobsForBook(bookId);
    ttsService?.cancelJobsForBook(bookId);
    const deleted = bookService.deleteBook(bookId);
    if (!deleted) {
      return c.json({ error: '书籍不存在' }, 404);
    }
    return c.json({ ok: true });
  });

  app.get('/:bookId/cover', (c) => {
    const cover = bookService.getCoverFile(c.req.param('bookId'));
    if (!cover) {
      return c.text('Not found', 404);
    }
    return new Response(new Uint8Array(cover.data), {
      status: 200,
      headers: {
        'Content-Type': cover.contentType,
        'Cache-Control': 'private, max-age=86400',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"
      }
    });
  });

  app.get('/:bookId/chapters/:chapterIndex', (c) => {
    const chapterIndex = Number(c.req.param('chapterIndex'));
    if (!Number.isInteger(chapterIndex) || chapterIndex < 0) {
      return c.json({ error: '无效的章节编号' }, 400);
    }

    const content = bookService.getChapterContent(c.req.param('bookId'), chapterIndex);
    if (!content) {
      return c.json({ error: '章节不存在' }, 404);
    }
    return c.json(content);
  });

  app.put('/:bookId/chapters/:chapterIndex/progress', async (c) => {
    const chapterIndex = Number(c.req.param('chapterIndex'));
    if (!Number.isInteger(chapterIndex) || chapterIndex < 0) {
      return c.json({ error: '无效的章节编号' }, 400);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateProgressSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '阅读进度参数无效' }, 400);
    }

    const ok = bookService.saveReadingProgress(
      c.req.param('bookId'),
      chapterIndex,
      parsed.data.progressParagraph
    );
    if (!ok) {
      return c.json({ error: '章节不存在' }, 404);
    }
    return c.json({ ok: true });
  });

  return app;
}
