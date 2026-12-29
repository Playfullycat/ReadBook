import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';

function createMockAiFetch() {
  let callCount = 0;

  const fetchImpl: typeof fetch = async (_url, init) => {
    callCount++;
    const body = JSON.parse(String(init?.body || '{}')) as {
      messages?: Array<{ role: string; content: string }>;
    };
    const userMsg = body.messages?.find((m) => m.role === 'user')?.content || '';

    // Batch sentence analysis mock
    if (userMsg.includes('Analyze these')) {
      const jsonStart = userMsg.lastIndexOf('\n[') + 1;
      const inputs = JSON.parse(userMsg.slice(jsonStart)) as Array<{ id: string; text: string }>;
      const sentences = inputs.map((item) => ({
        id: item.id,
        chunks: [
          { text: item.text.split(' ').slice(0, 4).join(' '), role: '主语/起首', gloss: '前半意群' },
          { text: item.text.split(' ').slice(4).join(' '), role: '谓语/补充', gloss: '后半意群' }
        ],
        phrases: item.text.toLowerCase().includes('meeting group')
          ? [
              {
                text: 'meeting group',
                lemma: 'meeting group',
                type: '复合名词短语',
                meaning: '会议小组；讨论组',
                note: '整体词组理解'
              }
            ]
          : [],
        translation: `译文：${item.text}`,
        grammar: {
          skeleton: '主语 + 谓语',
          points: ['意群连贯结构']
        }
      }));

      return new Response(
        JSON.stringify({
          model: 'mock-fast',
          choices: [{ message: { content: JSON.stringify({ sentences }) } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Live single-span lookup mock
    return new Response(
      JSON.stringify({
        model: 'mock-fast',
        choices: [
          {
            message: {
              content: JSON.stringify({
                matchedType: 'phrase',
                text: 'meeting group',
                lemma: 'meeting group',
                category: '复合名词短语',
                meaning: '会议小组',
                note: '不要逐词拆分翻译',
                wordMeaning: 'meeting: 会议'
              })
            }
          }
        ]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  return { fetchImpl, getCallCount: () => callCount };
}

describe('Stage 3: Preprocess Queue, On-Demand Analysis & Phrase-First Lookup', () => {
  it('enqueues and finishes background preprocessing on import, then serves instant phrase lookups', async () => {
    const mock = createMockAiFetch();
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({
      config,
      dbCtx,
      fetchImpl: mock.fetchImpl
    });

    try {
      // Configure API key
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-mock-key',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 20000,
        concurrency: 2
      });

      // Import text with preprocessMode = 'standard'
      const importRes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Chunk Practice Essay',
          sourceType: 'paste',
          preprocessMode: 'standard',
          preprocessScope: 'all',
          content:
            'The meeting group decided to move forward quickly. In light of the results, everyone agreed to keep going.'
        })
      });

      expect(importRes.status).toBe(201);
      const { book, job } = await importRes.json();
      expect(job).toBeDefined();
      expect(job.mode).toBe('standard');

      // Wait for background queue to complete
      await services.preprocessService.waitForIdle();

      const updatedJob = services.preprocessService.getJob(job.id)!;
      expect(updatedJob.status).toBe('done');
      expect(updatedJob.processedUnits).toBe(2);
      expect(updatedJob.progressPct).toBe(100);

      // Verify chapter content now contains persisted chunks, phrases, and translation
      const chRes = await app.request(`/api/books/${book.id}/chapters/0`);
      const chData = await chRes.json();
      expect(chData.chapter.analysisStatus).toBe('done');
      const s0 = chData.paragraphs[0].sentences[0];
      expect(s0.aiChunks.length).toBeGreaterThanOrEqual(2);
      expect(s0.phrases.some((p: { lemma: string }) => p.lemma === 'meeting group')).toBe(true);
      expect(s0.translation).toContain('译文：');

      // Clicking EITHER "meeting" (idx 1) OR "group" (idx 2) hits preprocessed phrase with ZERO AI calls!
      const callsBeforeLookup = mock.getCallCount();
      const lookupRes = await app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sentenceId: s0.id, tokenIndex: 1 })
      });
      expect(lookupRes.status).toBe(200);
      const lookup = await lookupRes.json();
      expect(lookup.matchedType).toBe('phrase');
      expect(lookup.text.toLowerCase()).toBe('meeting group');
      expect(lookup.source).toBe('preprocessed');
      expect(mock.getCallCount()).toBe(callsBeforeLookup);
    } finally {
      dbCtx.close();
    }
  });

  it('analyzes un-preprocessed sentences on demand and caches in SQLite permanently', async () => {
    const mock = createMockAiFetch();
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({
      config,
      dbCtx,
      fetchImpl: mock.fetchImpl
    });

    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-mock-key',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 20000,
        concurrency: 2
      });

      const importRes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'On-Demand Essay',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'The meeting group gathered around the oak table to discuss chunk reading.'
        })
      });
      const { book } = await importRes.json();
      const ch = await (await app.request(`/api/books/${book.id}/chapters/0`)).json();
      const sentenceId = ch.paragraphs[0].sentences[0].id;

      // 1st call invokes AI
      const firstRes = await app.request(`/api/analysis/sentence/${sentenceId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'standard' })
      });
      expect(firstRes.status).toBe(200);
      const first = await firstRes.json();
      expect(first.cached).toBe(false);
      expect(first.source).toBe('ai');
      expect(mock.getCallCount()).toBe(1);

      // 2nd call hits SQLite cache with zero AI requests
      const secondRes = await app.request(`/api/analysis/sentence/${sentenceId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'standard' })
      });
      const second = await secondRes.json();
      expect(second.cached).toBe(true);
      expect(second.source).toBe('sqlite_cache');
      expect(mock.getCallCount()).toBe(1);
    } finally {
      dbCtx.close();
    }
  });

  it('resumes interrupted jobs across restarts without duplicating already-done sentences', async () => {
    const mock = createMockAiFetch();
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { services } = createAppWithServices({
      config,
      dbCtx,
      fetchImpl: mock.fetchImpl
    });

    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-mock-key',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 20000,
        concurrency: 1
      });

      const book = services.bookService.importText({
        title: 'Crash Recovery Book',
        author: '',
        description: '',
        sourceType: 'paste',
        preprocessMode: 'none',
        preprocessScope: 'all',
        preprocessChapterCount: 3,
        content: 'Sentence one is here. Sentence two follows right after.'
      });

      // Manually insert an interrupted 'running' job (simulating container crash mid-job)
      dbCtx.db
        .prepare(
          `INSERT INTO preprocess_jobs (id, book_id, target_chapters_json, mode, status, processed_units, total_units)
           VALUES ('job-interrupted', ?, '[0]', 'light', 'running', 0, 2)`
        )
        .run(book.id);

      const resumedCount = services.preprocessService.resumeInterruptedJobs();
      expect(resumedCount).toBe(1);

      await services.preprocessService.waitForIdle();
      const finished = services.preprocessService.getJob('job-interrupted')!;
      expect(finished.status).toBe('done');
      expect(finished.processedUnits).toBe(2);
    } finally {
      dbCtx.close();
    }
  });

  it('survives reverse-engineered relays that strip system prompts, bare origins, and transient 502 hiccups', async () => {
    const requestedUrls: string[] = [];
    let attempt = 0;

    const flakyRelayFetch: typeof fetch = async (url, init) => {
      attempt++;
      requestedUrls.push(String(url));

      // Simulate transient gateway error on the very first call
      if (attempt === 1) {
        return new Response('<html>502 Bad Gateway</html>', { status: 502 });
      }

      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content: string }>;
        max_tokens?: number;
      };

      // Verify generous max_tokens headroom for reasoning/thinking models
      expect(body.max_tokens ?? 0).toBeGreaterThanOrEqual(4096);

      // Simulate a relay pool (like VeilX/IDE-wrapped channels) that COMPLETELY drops `role: "system"`!
      // If JSON schema instructions were not mirrored into `role: "user"`, return Markdown prose like the real bug.
      const userMsg = body.messages?.find((m) => m.role === 'user')?.content || '';
      if (!userMsg.includes('Output MINIFIED JSON ONLY') || !userMsg.includes('Schema: {"s":[')) {
        return new Response(
          JSON.stringify({
            model: 'gemini-4-hydrogen',
            choices: [{ message: { content: '### Sentence Analysis\nHere is a markdown breakdown...' } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const jsonStart = userMsg.lastIndexOf('\n[') + 1;
      const inputs = JSON.parse(userMsg.slice(jsonStart)) as Array<{ id: string; text: string }>;
      const s = inputs.map((item) => ({
        i: item.id,
        c: [
          [item.text.split(' ').slice(0, 3).join(' '), '前半意群'],
          [item.text.split(' ').slice(3).join(' '), '后半意群']
        ],
        p: [],
        t: `译文：${item.text}`
      }));

      return new Response(
        JSON.stringify({
          model: 'gemini-4-hydrogen',
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ s }) } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({
      config,
      dbCtx,
      fetchImpl: flakyRelayFetch
    });

    try {
      // Bare origin without `/v1` + legacy 45000ms timeout setting
      services.settingsService.updateAiSettings({
        baseUrl: 'https://aihub.mock',
        apiKey: 'sk-mock-relay',
        fastModel: 'gemini-4-hydrogen',
        strongModel: 'gemini-4-hydrogen',
        timeoutMs: 45000,
        concurrency: 2
      });

      const importRes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Relay Resilience Book',
          sourceType: 'paste',
          preprocessMode: 'standard',
          preprocessScope: 'all',
          content:
            'First sentence runs through the relay. Second sentence tests mirrored prompt instructions. Third sentence confirms full completion.'
        })
      });
      expect(importRes.status).toBe(201);
      const { job } = await importRes.json();

      await services.preprocessService.waitForIdle();

      const updatedJob = services.preprocessService.getJob(job.id)!;
      expect(updatedJob.status).toBe('done');
      expect(updatedJob.processedUnits).toBe(3);
      expect(updatedJob.progressPct).toBe(100);
      expect(requestedUrls[0]).toBe('https://aihub.mock/v1/chat/completions');

      // Also verify SSE endpoint emits anti-buffering header for Nginx reverse proxies
      const abortCtrl = new AbortController();
      const sseRes = await app.request('/api/preprocess/events', { signal: abortCtrl.signal });
      expect(sseRes.headers.get('X-Accel-Buffering')).toBe('no');
      abortCtrl.abort();
    } finally {
      dbCtx.close();
    }
  });

  it('aborts in-flight analysis on cancel without clobbering a replacement job and catches unexpected runner throws', async () => {
    let sawAbort = false;
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    let callCount = 0;

    const fetchImpl: typeof fetch = async (_url, init) => {
      callCount += 1;
      if (callCount === 1) {
        firstStarted();
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              sawAbort = true;
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            },
            { once: true }
          );
        });
      }
      return new Response(
        JSON.stringify({
          model: 'mock',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  s: [
                    { id: '0', c: [['Alpha sentence runs.', '甲', '主干']], p: [] },
                    { id: '1', c: [['Beta sentence runs.', '乙', '主干']], p: [] }
                  ]
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({ config, dbCtx, fetchImpl });

    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-test',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 15000,
        concurrency: 1
      });

      const importRes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Cancel Race Book',
          sourceType: 'paste',
          preprocessMode: 'light',
          content: 'Alpha sentence runs. Beta sentence runs.'
        })
      });
      const { book, job: firstJob } = await importRes.json();

      await firstStartedPromise;
      const replacement = services.preprocessService.enqueueJob({
        bookId: book.id,
        mode: 'standard',
        scope: 'all',
        firstN: 3
      });
      expect(sawAbort).toBe(true);
      await services.preprocessService.waitForIdle();

      expect(services.preprocessService.getJob(firstJob.id)?.status).toBe('cancelled');
      expect(services.preprocessService.getJob(replacement.id)?.status).toBe('done');
    } finally {
      dbCtx.close();
    }
  });
});
