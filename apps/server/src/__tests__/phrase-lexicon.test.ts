import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  ChapterWebPromptResponse,
  PhraseLookupResponse,
  StudioWebImportResponse,
  StudioWebPromptResponse
} from '@readbook/shared';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';

function createZeroKeyHarness(dbPath = ':memory:') {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-lexicon-'));
  const resolvedDbPath = dbPath === ':memory:' ? ':memory:' : path.join(tmpDir, dbPath);
  const config = loadConfig({
    dataDir: tmpDir,
    dbPath: resolvedDbPath,
    envAuthPassword: null
  });
  const dbCtx = createDatabase(resolvedDbPath);
  let outboundFetchCount = 0;

  const fetchImpl: typeof fetch = async (url) => {
    outboundFetchCount += 1;
    throw new Error(`Unexpected outbound fetch: ${String(url)}`);
  };

  const created = createAppWithServices({ config, dbCtx, fetchImpl });

  return {
    ...created,
    dbCtx,
    getOutboundFetchCount: () => outboundFetchCount,
    cleanup: () => {
      dbCtx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

describe('Global Phrase Lexicon, Prompt Deduplication & Chapter Glossary Inheritance', () => {
  it('harvests AI-discovered phrases from Book A and serves cross-book 0-network phrase_lexicon lookup on un-preprocessed Book B', async () => {
    const harness = createZeroKeyHarness();

    try {
      const bookARes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Book A Mystery',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'Leo promised to trace the postmark and inspect the silver pocket watch.'
        })
      });
      expect(bookARes.status).toBe(201);
      const { book: bookA } = await bookARes.json();

      const importARes = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: bookA.id,
          chapterIndex: 0,
          mode: 'standard',
          rawResponse: JSON.stringify({
            s: [
              {
                id: '0',
                c: [
                  ['Leo promised to trace the postmark', '利奥答应追查邮戳', '主谓宾'],
                  ['and inspect the silver pocket watch.', '并检查那块银怀表', '并列谓宾']
                ],
                p: [
                  ['trace the postmark', '追查邮戳', '动词短语', 'trace the postmark', '追踪信件寄出地'],
                  ['silver pocket watch', '银怀表', '复合名词', 'silver pocket watch']
                ],
                t: '利奥答应追查邮戳并检查那块银怀表。'
              }
            ]
          })
        })
      });
      expect(importARes.status).toBe(200);

      const bookBRes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Book B Unpreprocessed',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'Clara quietly traced the postmark beside the silver pocket watch.'
        })
      });
      expect(bookBRes.status).toBe(201);
      const { book: bookB } = await bookBRes.json();

      const chBRes = await harness.app.request(`/api/books/${bookB.id}/chapters/0`);
      const chB = await chBRes.json();
      const sentB = chB.paragraphs[0].sentences[0];
      expect(sentB.analyzedLevel).toBe('none');
      expect(sentB.phrases).toBeNull();

      const tracedIdx = sentB.tokens.findIndex((t: string) => t.toLowerCase() === 'traced');
      expect(tracedIdx).toBeGreaterThanOrEqual(0);

      const lookupTracedRes = await harness.app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sentenceId: sentB.id, tokenIndex: tracedIdx })
      });
      expect(lookupTracedRes.status).toBe(200);
      const lookupTraced = (await lookupTracedRes.json()) as PhraseLookupResponse;
      expect(lookupTraced.source).toBe('phrase_lexicon');
      expect(lookupTraced.matchedType).toBe('phrase');
      expect(lookupTraced.text.toLowerCase()).toBe('traced the postmark');
      expect(lookupTraced.lemma).toBe('trace the postmark');
      expect(lookupTraced.meaning).toBe('追查邮戳');
      expect(lookupTraced.note).toBe('追踪信件寄出地');

      const pocketIdx = sentB.tokens.findIndex((t: string) => t.toLowerCase() === 'pocket');
      const lookupWatchRes = await harness.app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sentenceId: sentB.id, tokenIndex: pocketIdx })
      });
      expect(lookupWatchRes.status).toBe(200);
      const lookupWatch = (await lookupWatchRes.json()) as PhraseLookupResponse;
      expect(lookupWatch.source).toBe('phrase_lexicon');
      expect(lookupWatch.text.toLowerCase()).toBe('silver pocket watch');
      expect(lookupWatch.meaning).toBe('银怀表');
      expect(harness.getOutboundFetchCount()).toBe(0);
    } finally {
      harness.cleanup();
    }
  });

  it('injects only text-intersecting known phrases into Web AI and API prompts and locally backfills skipped phrases', async () => {
    const capturedSystemPrompts: string[] = [];
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');

    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const sysMsg = body.messages?.find((m) => m.role === 'system')?.content || '';
      const userMsg = body.messages?.find((m) => m.role === 'user')?.content || '';
      capturedSystemPrompts.push(sysMsg);

      const jsonStart = userMsg.lastIndexOf('\n[') + 1;
      const inputs = JSON.parse(userMsg.slice(jsonStart)) as Array<{ id: string; text: string }>;
      const s = inputs.map((item) => ({
        id: item.id,
        c: [
          [item.text.split(' ').slice(0, 3).join(' '), '前半意群', '主谓'],
          [item.text.split(' ').slice(3).join(' '), '后半意群', '宾状']
        ],
        p: [],
        t: `译文：${item.text}`
      }));

      return new Response(
        JSON.stringify({
          model: 'mock-fast',
          choices: [{ message: { content: JSON.stringify({ s }) } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const { app, services } = createAppWithServices({ config, dbCtx, fetchImpl: mockFetch });

    try {
      const bookARes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Source Book A',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'Arthur hid the brass pendulum before they could trace the postmark.'
        })
      });
      const { book: bookA } = await bookARes.json();

      await app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: bookA.id,
          chapterIndex: 0,
          mode: 'standard',
          rawResponse: JSON.stringify({
            s: [
              {
                id: '0',
                c: [
                  ['Arthur hid the brass pendulum', '亚瑟藏起了黄铜钟摆', '主谓宾'],
                  ['before they could trace the postmark.', '在他们能追查邮戳之前', '状语从句']
                ],
                p: [
                  ['brass pendulum', '黄铜钟摆', '复合名词'],
                  ['trace the postmark', '追查邮戳', '动词短语']
                ],
                t: '亚瑟在他们追查邮戳前藏起了黄铜钟摆。'
              }
            ]
          })
        })
      });

      const bookBRes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Web AI Book B',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'She wanted to trace the postmark under the harbor lantern.'
        })
      });
      const { book: bookB } = await bookBRes.json();

      const webPromptRes = await app.request('/api/analysis/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookId: bookB.id, chapterIndex: 0, mode: 'standard' })
      });
      expect(webPromptRes.status).toBe(200);
      const webPrompt = (await webPromptRes.json()) as ChapterWebPromptResponse;
      expect(webPrompt.packets[0].prompt).toContain('Known phrases already stored');
      expect(webPrompt.packets[0].prompt).toContain('trace the postmark');
      expect(webPrompt.packets[0].prompt).not.toContain('brass pendulum');

      const webImportBRes = await app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: bookB.id,
          chapterIndex: 0,
          mode: 'standard',
          rawResponse: JSON.stringify({
            s: [
              {
                id: '0',
                c: [
                  ['She wanted to trace the postmark', '她想追查邮戳', '主谓宾'],
                  ['under the harbor lantern.', '在港口提灯下', '状语']
                ],
                p: [['harbor lantern', '港口提灯', '复合名词']],
                t: '她想在港口提灯下追查邮戳。'
              }
            ]
          })
        })
      });
      expect(webImportBRes.status).toBe(200);

      const chB = await (await app.request(`/api/books/${bookB.id}/chapters/0`)).json();
      const sentB = chB.paragraphs[0].sentences[0];
      expect(sentB.phrases.some((p: { lemma: string; meaning: string }) => p.lemma === 'trace the postmark' && p.meaning === '追查邮戳')).toBe(true);
      expect(sentB.phrases.some((p: { lemma: string; meaning: string }) => p.lemma === 'harbor lantern' && p.meaning === '港口提灯')).toBe(true);

      const postmarkIdxB = sentB.tokens.findIndex((t: string) => t.toLowerCase() === 'postmark');
      const lookupB = (await (
        await app.request('/api/analysis/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sentenceId: sentB.id, tokenIndex: postmarkIdxB })
        })
      ).json()) as PhraseLookupResponse;
      expect(lookupB.source).toBe('preprocessed');
      expect(lookupB.meaning).toBe('追查邮戳');

      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-mock',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 20000,
        concurrency: 1
      });

      const bookCRes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'API Preprocess Book C',
          sourceType: 'paste',
          preprocessMode: 'standard',
          preprocessScope: 'all',
          content: 'They will trace the postmark before midnight.'
        })
      });
      expect(bookCRes.status).toBe(201);
      const { book: bookC } = await bookCRes.json();
      await services.preprocessService.waitForIdle();

      expect(capturedSystemPrompts).toHaveLength(1);
      expect(capturedSystemPrompts[0]).toContain('Known phrases already stored');
      expect(capturedSystemPrompts[0]).toContain('trace the postmark');
      expect(capturedSystemPrompts[0]).not.toContain('brass pendulum');

      const chC = await (await app.request(`/api/books/${bookC.id}/chapters/0`)).json();
      const sentC = chC.paragraphs[0].sentences[0];
      expect(
        sentC.phrases.some(
          (p: { lemma: string; meaning: string }) =>
            p.lemma === 'trace the postmark' && p.meaning === '追查邮戳'
        )
      ).toBe(true);

      const postmarkIdxC = sentC.tokens.findIndex((t: string) => t.toLowerCase() === 'postmark');
      const lookupC = (await (
        await app.request('/api/analysis/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sentenceId: sentC.id, tokenIndex: postmarkIdxC })
        })
      ).json()) as PhraseLookupResponse;
      expect(lookupC.source).toBe('preprocessed');
      expect(lookupC.meaning).toBe('追查邮戳');
    } finally {
      dbCtx.close();
    }
  });

  it('preserves AI contextual meaning override instead of overwriting with stored lexicon meaning', async () => {
    const harness = createZeroKeyHarness();

    try {
      const bookARes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Polysemy Book A',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'The two sisters decided to make up after the argument.'
        })
      });
      const { book: bookA } = await bookARes.json();

      await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: bookA.id,
          chapterIndex: 0,
          mode: 'standard',
          rawResponse: JSON.stringify({
            s: [
              {
                id: '0',
                c: [
                  ['The two sisters decided to make up', '两姐妹决定和好', '主谓'],
                  ['after the argument.', '在争吵之后', '状语']
                ],
                p: [['make up', '和好', '动词短语']],
                t: '两姐妹在争吵后决定和好。'
              }
            ]
          })
        })
      });

      const bookBRes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Polysemy Book B',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'He tried to make up a wild excuse before dinner.'
        })
      });
      const { book: bookB } = await bookBRes.json();

      await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: bookB.id,
          chapterIndex: 0,
          mode: 'standard',
          rawResponse: JSON.stringify({
            s: [
              {
                id: '0',
                c: [
                  ['He tried to make up', '他试图编造', '主谓'],
                  ['a wild excuse before dinner.', '晚饭前一个离谱的借口', '宾状']
                ],
                p: [['make up', '编造', '动词短语']],
                t: '晚饭前他试图编造一个离谱的借口。'
              }
            ]
          })
        })
      });

      const chB = await (await harness.app.request(`/api/books/${bookB.id}/chapters/0`)).json();
      const sentB = chB.paragraphs[0].sentences[0];
      const makeUp = sentB.phrases.find((p: { lemma: string }) => p.lemma === 'make up');
      expect(makeUp).toBeDefined();
      expect(makeUp.meaning).toBe('编造');

      const makeIdx = sentB.tokens.findIndex((t: string) => t.toLowerCase() === 'make');
      const lookup = (await (
        await harness.app.request('/api/analysis/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sentenceId: sentB.id, tokenIndex: makeIdx })
        })
      ).json()) as PhraseLookupResponse;
      expect(lookup.source).toBe('preprocessed');
      expect(lookup.meaning).toBe('编造');
    } finally {
      harness.cleanup();
    }
  });

  it('deduplicates Chapter 2+ Studio prompts and inherits earlier-chapter glossaries and phrases with zero network calls', async () => {
    const harness = createZeroKeyHarness();

    try {
      const createRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: {
            kind: 'novel_create',
            params: {
              genre: 'mystery',
              targetChapters: 3,
              wordsPerChapter: 300,
              annotateChunks: true
            }
          },
          rawResponse: JSON.stringify({
            title: 'The Silver Watch Mystery',
            description: '银怀表与蓝色挂钟的悬疑连载。',
            setting: 'Foggy coastal bookshop',
            characters: [{ name: 'Clara', role: '主角', traits: '冷静敏锐的店员' }],
            outline: ['Chapter 1: The Silver Watch', 'Chapter 2: Harbor Trail'],
            chapterTitle: 'Chapter 1: The Silver Watch',
            paragraphs: [
              [
                {
                  text: 'Clara noticed his silver watch beside the blue wall clock.',
                  c: [
                    ['Clara noticed', '克拉拉注意到', '主谓'],
                    ['his silver watch', '他的银怀表', '宾语'],
                    ['beside the blue wall clock.', '在蓝色挂钟旁', '状语']
                  ],
                  p: [['blue wall clock', '蓝色挂钟', '复合名词']],
                  t: '克拉拉注意到蓝色挂钟旁他的银怀表。'
                }
              ]
            ],
            w: [['watch', 'n.', '怀表；手表', '此处指银怀表而非动词观看']],
            chapterSummary: 'Clara spotted a silver watch next to the blue wall clock.',
            storySummary: 'Clara spotted a silver watch next to the blue wall clock.',
            nextPlotHooks: ['继续追查银怀表的主人']
          })
        })
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as StudioWebImportResponse;

      const ch2PromptRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'novel_continue',
          bookId: created.book.id,
          params: {
            directionHint: '继续追查银怀表的主人',
            annotateChunks: true
          }
        })
      });
      expect(ch2PromptRes.status).toBe(200);
      const ch2Prompt = (await ch2PromptRes.json()) as StudioWebPromptResponse;
      expect(ch2Prompt.prompt).toContain('Already explained in earlier chapters of this novel');
      expect(ch2Prompt.prompt).toContain('watch');
      expect(ch2Prompt.prompt).toContain('blue wall clock');

      const ch2ImportRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: {
            kind: 'novel_continue',
            bookId: created.book.id,
            params: {
              directionHint: '继续追查银怀表的主人',
              annotateChunks: true
            }
          },
          rawResponse: JSON.stringify({
            chapterTitle: 'Chapter 2: Harbor Trail',
            paragraphs: [
              [
                {
                  text: 'She checked the watch again under the blue wall clock.',
                  c: [
                    ['She checked the watch again', '她再次检查了怀表', '主谓宾'],
                    ['under the blue wall clock.', '在蓝色挂钟下面', '状语']
                  ],
                  p: [],
                  t: '她在蓝色挂钟下再次检查了怀表。'
                }
              ]
            ],
            w: [],
            chapterSummary: 'Clara inspected the watch under the blue wall clock.',
            updatedSummary: 'Clara inspected the watch under the blue wall clock.',
            nextPlotHooks: ['前往码头核对线索']
          })
        })
      });
      expect(ch2ImportRes.status).toBe(201);

      const ch2Res = await harness.app.request(`/api/books/${created.book.id}/chapters/1`);
      expect(ch2Res.status).toBe(200);
      const ch2 = await ch2Res.json();
      expect(
        ch2.glossary.some(
          (g: { word: string; meaning: string }) => g.word === 'watch' && g.meaning === '怀表；手表'
        )
      ).toBe(true);

      const ch2Sent = ch2.paragraphs[0].sentences[0];
      expect(
        ch2Sent.phrases.some(
          (p: { lemma: string; meaning: string }) =>
            p.lemma === 'blue wall clock' && p.meaning === '蓝色挂钟'
        )
      ).toBe(true);

      const watchIdx = ch2Sent.tokens.findIndex((t: string) => t.toLowerCase() === 'watch');
      expect(watchIdx).toBeGreaterThanOrEqual(0);
      const lookupWatchRes = await harness.app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sentenceId: ch2Sent.id, tokenIndex: watchIdx })
      });
      expect(lookupWatchRes.status).toBe(200);
      const lookupWatch = (await lookupWatchRes.json()) as PhraseLookupResponse;
      expect(lookupWatch.source).toBe('chapter_glossary');
      expect(lookupWatch.meaning).toBe('怀表；手表');
      expect(harness.getOutboundFetchCount()).toBe(0);
    } finally {
      harness.cleanup();
    }
  });

  it('harvests idempotently, merges variants without duplicating rows, ignores backfilled supplements, blocks adjective degree false positives, and reloads after db reopen', async () => {
    const harness = createZeroKeyHarness('lexicon-reopen.db');

    try {
      const { phraseLexiconService } = harness.services;
      const countRows = () =>
        Number(
          (
            harness.dbCtx.db
              .prepare('SELECT COUNT(*) AS cnt FROM phrase_lexicon')
              .get() as { cnt: number }
          ).cnt
        );

      const rejectedCount = phraseLexiconService.harvestPhrases(
        [
          { text: 'watch', meaning: '怀表' },
          { text: 'in the', meaning: '在……里' },
          { text: 'of a', meaning: '一个的' },
          { text: 'trace the postmark', meaning: '   ' }
        ],
        'ai'
      );
      expect(rejectedCount).toBe(0);
      expect(countRows()).toBe(0);

      const firstHarvest = phraseLexiconService.harvestPhrases(
        [
          {
            text: 'Trace the postmark,',
            lemma: 'trace the postmark',
            type: '动词短语',
            meaning: '追查邮戳',
            note: '用于追踪信件来源'
          },
          {
            text: 'close look',
            lemma: 'close look',
            type: '复合名词',
            meaning: '仔细察看'
          }
        ],
        'ai'
      );
      expect(firstHarvest).toBe(2);

      const secondHarvest = phraseLexiconService.harvestPhrases(
        [
          {
            text: 'traced the postmark',
            lemma: 'trace the postmark',
            type: '动词短语',
            meaning: '追查邮戳',
            note: ''
          }
        ],
        'web_ai'
      );
      expect(secondHarvest).toBe(1);
      expect(countRows()).toBe(2);

      const bookRes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Backfill Provenance Test',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'In light of the clue, she traced the postmark and took a closer look.'
        })
      });
      const { book } = await bookRes.json();

      await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          rawResponse: JSON.stringify({
            s: [
              {
                id: '0',
                c: [
                  ['In light of the clue,', '鉴于这条线索', '状语'],
                  ['she traced the postmark', '她追查了邮戳', '主谓宾'],
                  ['and took a closer look.', '并凑近细看', '并列谓宾']
                ],
                p: [],
                t: '鉴于这条线索，她追查了邮戳并凑近细看。'
              }
            ]
          })
        })
      });

      const row = harness.dbCtx.db
        .prepare('SELECT variants_json, hit_count, note, source FROM phrase_lexicon WHERE normalized_lemma = ?')
        .get('trace the postmark') as {
        variants_json: string;
        hit_count: number;
        note: string;
        source: string;
      };
      expect(Number(row.hit_count)).toBe(2);
      expect(row.source).toBe('web_ai');
      expect(row.note).toBe('用于追踪信件来源');
      expect(JSON.parse(row.variants_json)).toEqual(
        expect.arrayContaining(['trace the postmark', 'traced the postmark'])
      );
      expect(countRows()).toBe(2);

      const comparativeCheck = phraseLexiconService.detectLexiconPhrasesInTokens([
        'She',
        'took',
        'a',
        'closer',
        'look',
        '.'
      ]);
      expect(comparativeCheck).toHaveLength(0);

      harness.dbCtx.reopen();
      const afterReopen = phraseLexiconService.detectLexiconPhrasesInTokens([
        'She',
        'traced',
        'the',
        'postmark',
        '.'
      ]);
      expect(afterReopen).toHaveLength(1);
      expect(afterReopen[0].meaning).toBe('追查邮戳');
      expect(afterReopen[0].note).toBe('用于追踪信件来源');
    } finally {
      harness.cleanup();
    }
  });
});
