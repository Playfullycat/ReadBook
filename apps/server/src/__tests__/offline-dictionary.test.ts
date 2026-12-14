import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  ChapterContent,
  ChapterWebImportResponse,
  PhraseLookupResponse,
  StudioWebPromptResponse
} from '@readbook/shared';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';
import {
  getOfflineDictionaryStats,
  lookupOfflineWord,
  resolveWordCandidateLemmas
} from '../lib/offline-dictionary.js';

function createTestHarness(fetchImpl?: typeof fetch) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-dict-'));
  const config = loadConfig({
    dataDir: tmpDir,
    dbPath: ':memory:',
    envAuthPassword: null
  });
  const dbCtx = createDatabase(':memory:');
  let outboundFetchCount = 0;

  const wrappedFetch: typeof fetch = async (input, init) => {
    outboundFetchCount += 1;
    if (fetchImpl) {
      return fetchImpl(input, init);
    }
    throw new Error(`Unexpected outbound fetch: ${String(input)}`);
  };

  const created = createAppWithServices({
    config,
    dbCtx,
    fetchImpl: wrappedFetch
  });

  return {
    ...created,
    getOutboundFetchCount: () => outboundFetchCount,
    cleanup: () => {
      dbCtx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

describe('Offline Dictionary & 3-Tier Contextual Glossary Lookup', () => {
  it('loads compact MIT ECDICT dataset with phonetics and resolves irregular, doubled, and possessive forms', () => {
    const stats = getOfflineDictionaryStats();
    expect(stats.loaded).toBe(true);
    expect(stats.entryCount).toBeGreaterThan(50000);
    expect(stats.inflectionCount).toBeGreaterThan(35000);

    const umbrella = lookupOfflineWord('umbrella');
    expect(umbrella).not.toBeNull();
    expect(umbrella?.lemma).toBe('umbrella');
    expect(umbrella?.phonetic).toContain('ə');
    expect(umbrella?.phonetic).not.toContain('ә');
    expect(umbrella?.meaning).toContain('伞');

    const stood = lookupOfflineWord('stood');
    expect(stood?.lemma).toBe('stand');
    expect(stood?.phonetic).toBe('stænd');
    expect(stood?.meaning).toContain('站');

    const tapped = lookupOfflineWord('tapped');
    expect(tapped?.lemma).toBe('tap');
    expect(tapped?.meaning).toContain('轻');

    const possessive = lookupOfflineWord("grandfather's");
    expect(possessive?.lemma).toBe('grandfather');
    expect(possessive?.meaning).toContain('祖父');

    expect(resolveWordCandidateLemmas('flickered')).toContain('flicker');
    expect(resolveWordCandidateLemmas('watches')).toContain('watch');
  });

  it('serves 0-network 3-tier lookup across preprocessed phrases, chapter contextual glossary (with lemma matching), and offline dictionary', async () => {
    const harness = createTestHarness();

    try {
      const articleTask = {
        kind: 'article' as const,
        params: {
          topic: 'A rainy morning inside a coastal bookshop',
          style: 'story' as const,
          wordCount: 250,
          cefrLevel: 'A2' as const,
          vocabSize: 1500,
          includeReviewPhrases: false,
          annotateChunks: true
        }
      };

      const promptRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(articleTask)
      });
      expect(promptRes.status).toBe(200);
      const promptBody = (await promptRes.json()) as StudioWebPromptResponse;
      expect(promptBody.prompt).toContain('"w"');
      expect(promptBody.prompt).toContain('offline dictionary');

      const importRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: articleTask,
          rawResponse: JSON.stringify({
            title: 'The Silver Watch',
            description: '测试三层混合查词的悬疑短篇。',
            paragraphs: [
              [
                {
                  text: 'Clara stood near the wet umbrella while the lamp flickered softly.',
                  c: [
                    ['Clara stood near the wet umbrella', '克拉拉站在湿雨伞旁', '主句'],
                    ['while the lamp flickered softly.', '此时灯光柔和闪烁', '状语从句']
                  ],
                  p: [],
                  t: '克拉拉站在湿漉漉的雨伞旁，台灯柔和地闪烁着。'
                },
                {
                  text: 'He pulled out a shining watch to move forward with his plan.',
                  c: [
                    ['He pulled out a shining watch', '他掏出一块闪亮的怀表', '主句'],
                    ['to move forward with his plan.', '以推进他的计划', '目的状语']
                  ],
                  p: [['move forward', '向前推进', '动词短语']],
                  t: '他掏出一块闪亮的怀表，准备推进他的计划。'
                }
              ]
            ],
            w: [
              ['watch', 'n.', '怀表；手表', '此处非动词观看，指银怀表'],
              ['flicker', 'v.', '摇曳；闪烁', '形容灯光微弱跳动']
            ]
          })
        })
      });
      expect(importRes.status).toBe(201);
      const { book } = await importRes.json();

      const chRes = await harness.app.request(`/api/books/${book.id}/chapters/0`);
      expect(chRes.status).toBe(200);
      const chBody = (await chRes.json()) as ChapterContent;
      expect(chBody.glossary).toHaveLength(2);
      expect(chBody.glossary?.[0].phonetic).toBeTruthy();

      const s0 = chBody.paragraphs[0].sentences[0];
      const s1 = chBody.paragraphs[0].sentences[1];

      const lookupToken = async (
        sentence: typeof s0,
        word: string,
        extra?: { preferWordOnly?: boolean; forceAi?: boolean }
      ) => {
        const idx = sentence.tokens.findIndex((t) => t.toLowerCase() === word.toLowerCase());
        expect(idx).toBeGreaterThanOrEqual(0);
        const res = await harness.app.request('/api/analysis/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sentenceId: sentence.id,
            tokenIndex: idx,
            ...extra
          })
        });
        expect(res.status).toBe(200);
        return (await res.json()) as PhraseLookupResponse;
      };

      const phraseHit = await lookupToken(s1, 'move');
      expect(phraseHit.source).toBe('preprocessed');
      expect(phraseHit.text.toLowerCase()).toBe('move forward');

      const wordOnlyInPhrase = await lookupToken(s1, 'move', { preferWordOnly: true });
      expect(wordOnlyInPhrase.source).toBe('offline_dict');
      expect(wordOnlyInPhrase.lemma).toBe('move');
      expect(wordOnlyInPhrase.phonetic).toBeTruthy();

      const watchHit = await lookupToken(s1, 'watch');
      expect(watchHit.source).toBe('chapter_glossary');
      expect(watchHit.meaning).toBe('怀表；手表');
      expect(watchHit.note).toBe('此处非动词观看，指银怀表');
      expect(watchHit.phonetic).toBe('wɒtʃ');
      expect(watchHit.dictionaryMeaning).toContain('手表');
      expect(watchHit.canEnhanceWithAi).toBe(false);

      const flickeredHit = await lookupToken(s0, 'flickered');
      expect(flickeredHit.source).toBe('chapter_glossary');
      expect(flickeredHit.lemma).toBe('flicker');
      expect(flickeredHit.meaning).toBe('摇曳；闪烁');

      const umbrellaHit = await lookupToken(s0, 'umbrella');
      expect(umbrellaHit.source).toBe('offline_dict');
      expect(umbrellaHit.lemma).toBe('umbrella');
      expect(umbrellaHit.meaning).toContain('伞');
      expect(umbrellaHit.phonetic).toContain('ə');

      const stoodHit = await lookupToken(s0, 'stood');
      expect(stoodHit.source).toBe('offline_dict');
      expect(stoodHit.lemma).toBe('stand');
      expect(stoodHit.meaning).toContain('站');

      expect(harness.getOutboundFetchCount()).toBe(0);
    } finally {
      harness.cleanup();
    }
  });

  it('merges glossary entries across chapter Web AI imports and supports optional forceAi enhancement with caching', async () => {
    const mockAiFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: 'mock-fast',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  matchedType: 'word',
                  text: 'counter',
                  lemma: 'counter',
                  category: 'n.',
                  meaning: '书店柜台',
                  note: '此处指旧书店里接待客人的木质柜台'
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const harness = createTestHarness(mockAiFetch);

    try {
      const importBookRes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Glossary Merge Book',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'Clara leaned on the wooden counter. She checked the brass key.'
        })
      });
      const { book } = await importBookRes.json();

      const webImport1 = await harness.app.request('/api/analysis/web-import', {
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
                c: [['Clara leaned on the wooden counter.', '克拉拉靠在木柜台上', '主句']],
                p: [],
                t: '克拉拉靠在木柜台上。'
              }
            ],
            w: [['lean', 'v.', '倚靠；斜靠', '此处指身体轻靠柜台']]
          })
        })
      });
      expect(webImport1.status).toBe(200);
      const importBody1 = (await webImport1.json()) as ChapterWebImportResponse;
      expect(importBody1.glossaryCount).toBe(1);

      const webImport2 = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          rawResponse: JSON.stringify({
            s: [
              {
                id: '1',
                c: [['She checked the brass key.', '她检查了黄铜钥匙', '主句']],
                p: [],
                t: '她检查了那把黄铜钥匙。'
              }
            ],
            w: [['brass', 'n.', '黄铜', '老式钥匙的材质']]
          })
        })
      });
      expect(webImport2.status).toBe(200);
      const importBody2 = (await webImport2.json()) as ChapterWebImportResponse;
      expect(importBody2.glossaryCount).toBe(1);

      const ch = (await (await harness.app.request(`/api/books/${book.id}/chapters/0`)).json()) as ChapterContent;
      expect(ch.glossary?.map((g) => g.lemma)).toEqual(expect.arrayContaining(['lean', 'brass']));

      harness.services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-test-enhance',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 20000,
        concurrency: 2
      });

      const s0 = ch.paragraphs[0].sentences[0];
      const counterIdx = s0.tokens.findIndex((t) => t.toLowerCase() === 'counter');

      const offlineFirst = (await (
        await harness.app.request('/api/analysis/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sentenceId: s0.id, tokenIndex: counterIdx })
        })
      ).json()) as PhraseLookupResponse;
      expect(offlineFirst.source).toBe('offline_dict');
      expect(offlineFirst.canEnhanceWithAi).toBe(true);
      expect(harness.getOutboundFetchCount()).toBe(0);

      const aiEnhanced = (await (
        await harness.app.request('/api/analysis/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sentenceId: s0.id, tokenIndex: counterIdx, forceAi: true })
        })
      ).json()) as PhraseLookupResponse;
      expect(aiEnhanced.source).toBe('ai_live');
      expect(aiEnhanced.meaning).toBe('书店柜台');
      expect(aiEnhanced.phonetic).toBeTruthy();
      expect(harness.getOutboundFetchCount()).toBe(1);

      const cachedNext = (await (
        await harness.app.request('/api/analysis/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sentenceId: s0.id, tokenIndex: counterIdx })
        })
      ).json()) as PhraseLookupResponse;
      expect(cachedNext.source).toBe('phrase_cache');
      expect(cachedNext.meaning).toBe('书店柜台');
      expect(harness.getOutboundFetchCount()).toBe(1);
    } finally {
      harness.cleanup();
    }
  });
});
