import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { joinTokens, splitIndicesToChunks } from '@readbook/shared';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';
import { splitSentences, tokenizeSentence } from '../lib/text-parser.js';
import { evaluateChunkSplits } from '../lib/chunk-critique.js';

describe('Unit 3: Settings/Backup Consistency, Preprocess State Machine, AI Alignment & Parsing', () => {
  it('preserves backup secret flags on GET /api/settings after PUT /api/backups/config', async () => {
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app } = createAppWithServices({ config, dbCtx });

    try {
      const putRes = await app.request('/api/backups/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'webdav',
          scheduleEnabled: false,
          cronExpression: '0 3 * * *',
          retentionCount: 7,
          encryptBackups: true,
          encryptionPassword: 'backup-enc-secret',
          webdav: {
            url: 'https://dav.example.com/dav',
            username: 'reader',
            password: 'dav-password-123',
            remotePath: '/ReadBookBackups'
          },
          s3: {
            endpoint: 'https://s3.example.com',
            region: 'auto',
            bucket: 'my-bucket',
            prefix: 'readbook-backups/',
            accessKeyId: 'AKIA123',
            secretAccessKey: 's3-secret-xyz',
            forcePathStyle: true
          }
        })
      });
      expect(putRes.status).toBe(200);

      const getRes = await app.request('/api/settings');
      expect(getRes.status).toBe(200);
      const settings = await getRes.json();
      expect(settings.backup.hasEncryptionPassword).toBe(true);
      expect(settings.backup.webdav.hasPassword).toBe(true);
      expect(settings.backup.s3.hasSecretAccessKey).toBe(true);
    } finally {
      dbCtx.close();
    }
  });

  it('rolls back both SQLite DB and booksDir files atomically if backup restore fails mid-swap', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-atomic-restore-'));
    const dbPath = path.join(tmpDir, 'readbook.db');

    try {
      const config = loadConfig({ dataDir: tmpDir, dbPath, envAuthPassword: null });
      const dbCtx = createDatabase(dbPath);
      const { services } = createAppWithServices({ config, dbCtx });

      try {
        const book1 = services.bookService.importText({
          title: 'Book One',
          author: '',
          description: '',
          sourceType: 'txt',
          preprocessMode: 'none',
          preprocessScope: 'all',
          preprocessChapterCount: 1,
          content: 'Chapter 1\n\nOriginal book one text on disk.'
        });

        const snapshot = await services.backupService.exportLocalBackup();

        const book2 = services.bookService.importText({
          title: 'Book Two Added Later',
          author: '',
          description: '',
          sourceType: 'txt',
          preprocessMode: 'none',
          preprocessScope: 'all',
          preprocessChapterCount: 1,
          content: 'Chapter 1\n\nBook two must survive a failed restore.'
        });
        const book2Dir = path.join(config.booksDir, book2.id);
        expect(fs.existsSync(book2Dir)).toBe(true);

        const origRename = fs.renameSync;
        const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((oldP, newP) => {
          if (String(oldP).endsWith('.restoring') && String(newP) === config.booksDir) {
            throw new Error('Simulated EBUSY during booksDir swap');
          }
          return origRename(oldP, newP);
        });

        try {
          await expect(services.backupService.restoreFromBuffer(snapshot.buffer)).rejects.toThrow(
            /Simulated EBUSY/
          );
        } finally {
          renameSpy.mockRestore();
        }

        const booksAfterRollback = services.bookService.listBooks();
        expect(booksAfterRollback.map((b) => b.id)).toContain(book1.id);
        expect(booksAfterRollback.map((b) => b.id)).toContain(book2.id);
        expect(fs.existsSync(path.join(config.booksDir, book1.id))).toBe(true);
        expect(fs.existsSync(book2Dir)).toBe(true);
      } finally {
        dbCtx.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles pause-then-immediate-resume while a batch is in flight, coalesces duplicate jobs, and protects deep chunks from light downgrade', async () => {
    let callIdx = 0;
    let releaseFirstBatch!: () => void;
    const firstBatchEntered = new Promise<void>((resolve) => {
      releaseFirstBatch = resolve;
    });
    let allowFirstBatchReturn!: () => void;
    const firstBatchGate = new Promise<void>((resolve) => {
      allowFirstBatchReturn = resolve;
    });

    const slowFetch: typeof fetch = async (_url, init) => {
      callIdx++;
      const currentCall = callIdx;
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const userMsg = body.messages?.find((m) => m.role === 'user')?.content || '';
      const jsonStart = userMsg.lastIndexOf('\n[') + 1;
      const inputs = JSON.parse(userMsg.slice(jsonStart)) as Array<{ id: string; text: string }>;

      if (currentCall === 1) {
        releaseFirstBatch();
        await firstBatchGate;
      }

      const s = inputs.map((item) => ({
        i: item.id,
        c: [
          [item.text.split(' ').slice(0, 2).join(' '), '前半'],
          [item.text.split(' ').slice(2).join(' '), '后半']
        ],
        p: [['meeting group', '会议小组', '复合名词']],
        t: `译：${item.text}`,
        g: { sk: 'S+V', pts: ['核心句型'] }
      }));

      return new Response(
        JSON.stringify({
          model: 'mock-fast',
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ s }) } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { services } = createAppWithServices({ config, dbCtx, fetchImpl: slowFetch });

    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-mock',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 20000,
        concurrency: 1
      });

      const book = services.bookService.importText({
        title: 'Race Condition Book',
        author: '',
        description: '',
        sourceType: 'paste',
        preprocessMode: 'none',
        preprocessScope: 'all',
        preprocessChapterCount: 1,
        content:
          'First sentence has meeting group here. Second sentence follows cleanly. Third sentence forces a second batch. Fourth sentence wraps up the test.'
      });

      const job1 = services.preprocessService.enqueueJob({
        bookId: book.id,
        mode: 'deep',
        scope: 'all',
        firstN: 1
      });

      const jobDup = services.preprocessService.enqueueJob({
        bookId: book.id,
        mode: 'deep',
        scope: 'all',
        firstN: 1
      });
      expect(jobDup.id).toBe(job1.id);

      await firstBatchEntered;

      services.preprocessService.pauseJob(job1.id);
      services.preprocessService.resumeJob(job1.id);

      allowFirstBatchReturn();
      await services.preprocessService.waitForIdle();

      const finished = services.preprocessService.getJob(job1.id)!;
      expect(finished.status).toBe('done');
      expect(finished.processedUnits).toBe(4);

      const chBefore = services.bookService.getChapterContent(book.id, 0)!;
      const sent0 = chBefore.paragraphs[0].sentences[0];
      expect(sent0.analyzedLevel).toBe('deep');
      expect(sent0.phrases?.length).toBe(1);

      services.analysisService.saveSentenceAnalysis(
        sent0.id,
        {
          id: sent0.id,
          chunks: [{ start: 0, end: sent0.tokens.length - 1, gloss: '粗略切分' }],
          phrases: [],
          translation: null,
          grammar: null
        },
        'light'
      );

      const sentAfter = services.analysisService.getSentenceRecord(sent0.id)!;
      expect(sentAfter.analyzedLevel).toBe('deep');
      expect(sentAfter.phrases?.length).toBe(1);
      expect(sentAfter.aiChunks?.length).toBeGreaterThanOrEqual(2);
    } finally {
      dbCtx.close();
    }
  });

  it('retains mirrored prompt on response_format 400 fallback and aligns 1-based AI sentence IDs accurately', async () => {
    let calls = 0;
    const quirkRelayFetch: typeof fetch = async (_url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content: string }>;
        response_format?: unknown;
      };

      if (body.response_format) {
        return new Response(
          JSON.stringify({ error: { message: 'response_format json_object is not supported' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const userMsg = body.messages?.find((m) => m.role === 'user')?.content || '';
      if (!userMsg.includes('Output MINIFIED JSON ONLY')) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'Markdown prose fallback bug!' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          model: 'quirk-model',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  s: [
                    {
                      i: '1',
                      c: [['Alpha team', '阿尔法团队'], ['won the match.', '赢得了比赛。']],
                      p: [],
                      t: '阿尔法团队赢得了比赛。'
                    },
                    {
                      i: '2',
                      c: [['Beta squad', '贝塔小队'], ['celebrated loudly.', '大声庆祝。']],
                      p: [],
                      t: '贝塔小队大声庆祝。'
                    }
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
    const { services } = createAppWithServices({ config, dbCtx, fetchImpl: quirkRelayFetch });

    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.quirk.local/v1',
        apiKey: 'sk-quirk',
        fastModel: 'quirk-model',
        strongModel: 'quirk-model',
        timeoutMs: 20000,
        concurrency: 1
      });

      const book = services.bookService.importText({
        title: '1-Based ID Test',
        author: '',
        description: '',
        sourceType: 'paste',
        preprocessMode: 'none',
        preprocessScope: 'all',
        preprocessChapterCount: 1,
        content: 'Alpha team won the match. Beta squad celebrated loudly.'
      });

      const job = services.preprocessService.enqueueJob({
        bookId: book.id,
        mode: 'standard',
        scope: 'all',
        firstN: 1
      });
      await services.preprocessService.waitForIdle();

      expect(services.preprocessService.getJob(job.id)?.status).toBe('done');
      expect(calls).toBe(2);

      const ch = services.bookService.getChapterContent(book.id, 0)!;
      const [s0, s1] = ch.paragraphs[0].sentences;
      expect(s0.translation).toBe('阿尔法团队赢得了比赛。');
      expect(s1.translation).toBe('贝塔小队大声庆祝。');
    } finally {
      dbCtx.close();
    }
  });

  it('tokenizes Unicode words, alphanumerics, straight quotes, and Unicode ellipsis cleanly and penalizes over-split short sentences', () => {
    const sample = 'In the 1990s, café culture said, "move forward" today.';
    const tokens = tokenizeSentence(sample);
    expect(tokens).toContain('1990s');
    expect(tokens).toContain('café');
    expect(joinTokens(tokens)).toBe(sample);

    const ellipsisSentences = splitSentences('Well… maybe we should wait. Next sentence starts here.');
    expect(ellipsisSentences).toHaveLength(2);
    expect(ellipsisSentences[0]).toBe('Well… maybe we should wait.');

    const shortTokens = ['Birds', 'sing', 'at', 'dawn', '.'];
    const overSplit = evaluateChunkSplits({
      tokens: shortTokens,
      userChunks: splitIndicesToChunks(shortTokens.length, [0, 1, 2]),
      aiChunks: [{ start: 0, end: 4 }],
      phrases: []
    });
    expect(overSplit.score).toBeLessThan(75);
  });
});
