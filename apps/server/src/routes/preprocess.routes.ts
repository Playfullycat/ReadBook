import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { startPreprocessSchema, type PreprocessSseEvent } from '@readbook/shared';
import type { PreprocessService } from '../services/preprocess.service.js';

export function createPreprocessRoutes(preprocessService: PreprocessService): Hono {
  const app = new Hono();

  app.get('/jobs', (c) => {
    const bookId = c.req.query('bookId') || undefined;
    return c.json({ jobs: preprocessService.listJobs(bookId) });
  });

  app.post('/jobs', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = startPreprocessSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '预处理参数无效' }, 400);
    }

    try {
      const job = preprocessService.enqueueJob(parsed.data);
      return c.json({ job }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '创建预处理任务失败' }, 400);
    }
  });

  app.post('/jobs/:jobId/pause', (c) => {
    const job = preprocessService.pauseJob(c.req.param('jobId'));
    if (!job) return c.json({ error: '任务不存在' }, 404);
    return c.json({ job });
  });

  app.post('/jobs/:jobId/resume', (c) => {
    const job = preprocessService.resumeJob(c.req.param('jobId'));
    if (!job) return c.json({ error: '任务不存在' }, 404);
    return c.json({ job });
  });

  app.post('/jobs/:jobId/retry', (c) => {
    const job = preprocessService.retryJob(c.req.param('jobId'));
    if (!job) return c.json({ error: '任务不存在' }, 404);
    return c.json({ job });
  });

  app.post('/jobs/:jobId/cancel', (c) => {
    const job = preprocessService.cancelJob(c.req.param('jobId'));
    if (!job) return c.json({ error: '任务不存在' }, 404);
    return c.json({ job });
  });

  app.get('/events', (c) => {
    // Disable Nginx / OpenResty / reverse-proxy response buffering so SSE frames flush immediately
    c.header('X-Accel-Buffering', 'no');
    c.header('Cache-Control', 'no-cache, no-transform');

    return streamSSE(c, async (stream) => {
      let closed = false;
      let resolveDone: (() => void) | null = null;
      const markClosed = () => {
        if (closed) return;
        closed = true;
        resolveDone?.();
      };

      const safeWrite = (msg: { event: string; data: string }) => {
        if (closed) return;
        void stream.writeSSE(msg).catch(() => {
          markClosed();
        });
      };

      const unsubscribe = preprocessService.subscribe((evt) => {
        safeWrite({
          event: 'message',
          data: JSON.stringify(evt)
        });
      });

      const unregisterCloser = preprocessService.registerSseCloser(() => {
        markClosed();
        void stream.close().catch(() => undefined);
      });

      const heartbeat = setInterval(() => {
        safeWrite({ event: 'ping', data: 'ok' });
      }, 15000);

      stream.onAbort(() => {
        markClosed();
      });

      try {
        const snapshot: PreprocessSseEvent = {
          type: 'snapshot',
          jobs: preprocessService.listJobs()
        };
        await stream
          .writeSSE({
            event: 'message',
            data: JSON.stringify(snapshot)
          })
          .catch(() => {
            markClosed();
          });

        if (!closed) {
          await new Promise<void>((resolve) => {
            resolveDone = resolve;
            if (closed) resolve();
          });
        }
      } finally {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        unregisterCloser();
      }
    });
  });

  return app;
}
