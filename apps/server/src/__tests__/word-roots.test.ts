import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';
import { lookupOfflineWordRoots } from '../lib/word-roots.js';

function createTestEnv(fetchImpl?: typeof fetch) {
  const config = loadConfig({
    dbPath: ':memory:',
    envAuthPassword: null
  });
  const dbCtx = createDatabase(':memory:');
  const { app, services } = createAppWithServices({ config, dbCtx, fetchImpl });
  return { config, dbCtx, app, services };
}

describe('Offline & AI Word Roots Engine + Analysis / Vocab Integration', () => {
  it('resolves offline Kaikki Wiktionary roots, etymology, origins, and hydrated dictionary siblings', () => {
    const imp = lookupOfflineWordRoots('import');
    expect(imp).not.toBeNull();
    expect(imp!.source).toBe('offline_roots');
    expect(imp!.lemma).toBe('import');
    expect(imp!.morphemes.map((m) => m.kind)).toEqual(['prefix', 'root']);
    const portMorpheme = imp!.morphemes.find((m) => m.part.includes('port'));
    expect(portMorpheme).toBeDefined();
    expect(portMorpheme!.meaning).toContain('carry');
    expect(imp!.etymology).toContain('portō');
    expect(imp!.siblings?.length).toBeGreaterThan(0);
    expect(imp!.siblings?.length).toBeLessThanOrEqual(6);
    expect(imp!.siblings?.some((s) => s.word === 'import')).toBe(false);
    expect(imp!.siblings?.some((s) => s.word === 'export' && s.meaning.length > 0)).toBe(true);

    const imported = lookupOfflineWordRoots('imported');
    expect(imported).not.toBeNull();
    expect(imported!.word).toBe('imported');
    expect(imported!.lemma).toBe('import');
    expect(imported!.source).toBe('offline_roots');
    expect(imported!.siblings?.some((s) => s.word === 'import' || s.word === 'imported')).toBe(
      false
    );

    const invisible = lookupOfflineWordRoots('invisible');
    expect(invisible).not.toBeNull();
    expect(invisible!.morphemes.map((m) => m.kind)).toEqual(['prefix', 'root', 'suffix']);
    for (const m of invisible!.morphemes) {
      expect(/[\u4e00-\u9fff]/.test(`${m.part}${m.origin}${m.meaning}`)).toBe(false);
    }

    const companion = lookupOfflineWordRoots('companion');
    expect(companion).not.toBeNull();
    expect(companion!.origins).toEqual(expect.arrayContaining(['Latin']));
    expect(companion!.morphemes.map((m) => m.kind)).toEqual(['prefix', 'root']);
    expect(companion!.etymology).toContain('bread');
    expect(companion!.siblings?.some((s) => s.word === 'company')).toBe(true);

    const disaster = lookupOfflineWordRoots('disaster');
    expect(disaster).not.toBeNull();
    expect(disaster!.etymology).toContain('star');
    expect(disaster!.siblings?.some((s) => s.word === 'astronomy')).toBe(true);

    const hospital = lookupOfflineWordRoots('hospital');
    expect(hospital).not.toBeNull();
    expect(hospital!.siblings?.some((s) => s.word === 'hotel')).toBe(true);

    const flowerpot = lookupOfflineWordRoots('flowerpot');
    expect(flowerpot).not.toBeNull();
    expect(flowerpot!.morphemes.map((m) => m.part)).toEqual(['flower', 'pot']);

    const earlier = lookupOfflineWordRoots('earlier');
    expect(earlier).not.toBeNull();
    expect(earlier!.lemma).toBe('early');

    expect(lookupOfflineWordRoots('streetlamp')).toBeNull();
  });

  it('attaches offline wordRoots on /api/analysis/lookup with 0 fetches and flags canAnalyzeRootsWithAi for unindexed words', async () => {
    let fetchCalls = 0;
    const mockFetch: typeof fetch = async () => {
      fetchCalls += 1;
      throw new Error('Unexpected outbound fetch');
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      const importRes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Etymology Reader',
          content: 'Inspectors imported invisible goods beneath the old streetlamp.'
        })
      });
      expect(importRes.status).toBe(201);
      const { book } = await importRes.json();

      const chapterRes = await app.request(`/api/books/${book.id}/chapters/0`);
      const chapter = await chapterRes.json();
      const sentence = chapter.paragraphs[0].sentences[0] as { id: string; tokens: string[] };
      const importedIdx = sentence.tokens.findIndex((t) => t.toLowerCase() === 'imported');
      const unindexedIdx = sentence.tokens.findIndex((t) => t.toLowerCase() === 'streetlamp');
      expect(importedIdx).toBeGreaterThanOrEqual(0);
      expect(unindexedIdx).toBeGreaterThanOrEqual(0);

      const importedLookupRes = await app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: sentence.id,
          tokenIndex: importedIdx,
          preferWordOnly: true
        })
      });
      expect(importedLookupRes.status).toBe(200);
      const importedLookup = await importedLookupRes.json();
      expect(importedLookup.matchedType).toBe('word');
      expect(importedLookup.source).toBe('offline_dict');
      expect(importedLookup.wordRoots?.source).toBe('offline_roots');
      expect(importedLookup.wordRoots?.lemma).toBe('import');
      expect(importedLookup.canAnalyzeRootsWithAi).toBe(false);
      expect(fetchCalls).toBe(0);

      const unindexedNoKeyRes = await app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: sentence.id,
          tokenIndex: unindexedIdx,
          preferWordOnly: true
        })
      });
      expect(unindexedNoKeyRes.status).toBe(200);
      const unindexedNoKey = await unindexedNoKeyRes.json();
      expect(unindexedNoKey.wordRoots).toBeNull();
      expect(unindexedNoKey.canAnalyzeRootsWithAi).toBe(false);

      const noKeyRootsRes = await app.request('/api/analysis/word-roots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: 'streetlamp' })
      });
      expect(noKeyRootsRes.status).toBe(400);

      const offlineRootsNoKeyRes = await app.request('/api/analysis/word-roots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: 'invisible' })
      });
      expect(offlineRootsNoKeyRes.status).toBe(200);
      const offlineRootsNoKey = await offlineRootsNoKeyRes.json();
      expect(offlineRootsNoKey.source).toBe('offline_roots');
      expect(fetchCalls).toBe(0);

      await app.request('/api/settings/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-roots-key',
          fastModel: 'gpt-4o-mini',
          strongModel: 'gpt-4o',
          timeoutMs: 30000,
          concurrency: 2
        })
      });

      const unindexedWithKeyRes = await app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: sentence.id,
          tokenIndex: unindexedIdx,
          preferWordOnly: true
        })
      });
      expect(unindexedWithKeyRes.status).toBe(200);
      const unindexedWithKey = await unindexedWithKeyRes.json();
      expect(unindexedWithKey.wordRoots).toBeNull();
      expect(unindexedWithKey.canAnalyzeRootsWithAi).toBe(true);
      expect(fetchCalls).toBe(0);
    } finally {
      dbCtx.close();
    }
  });

  it('analyzes unindexed words via POST /api/analysis/word-roots once, caches in SQLite, and attaches wordRoots to VocabService items', async () => {
    let aiCalls = 0;
    const mockFetch: typeof fetch = async () => {
      aiCalls += 1;
      return new Response(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  lemma: 'streetlamp',
                  origins: ['Old English', 'Greek'],
                  etymology: 'Compound of street (from Latin strata) + lamp (from Greek lampas, torch).',
                  morphemes: [
                    {
                      part: 'street',
                      kind: 'root',
                      origin: 'Old English',
                      meaning: 'paved road in a town or city',
                      siblings: ['streetlamp', 'streetcar', 'streetlight', 'sidewalk']
                    },
                    {
                      part: 'lamp',
                      kind: 'root',
                      origin: 'Greek',
                      meaning: 'light source, torch',
                      siblings: ['lantern', 'lamppost', 'headlamp']
                    }
                  ],
                  siblings: ['streetlight', 'lantern', 'streetcar']
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      await app.request('/api/settings/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-roots-live',
          fastModel: 'gpt-4o-mini',
          strongModel: 'gpt-4o',
          timeoutMs: 30000,
          concurrency: 2
        })
      });

      const importRes = await app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Harbor Walk',
          content: 'Warm light spilled from tall streetlamps along the harbor.'
        })
      });
      const { book } = await importRes.json();
      const chapterRes = await app.request(`/api/books/${book.id}/chapters/0`);
      const chapter = await chapterRes.json();
      const sentence = chapter.paragraphs[0].sentences[0] as { id: string; tokens: string[] };
      const targetIdx = sentence.tokens.findIndex((t) => t.toLowerCase() === 'streetlamps');

      const aiRes = await app.request('/api/analysis/word-roots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: 'streetlamp',
          sentenceContext: 'Warm light spilled from tall streetlamps along the harbor.'
        })
      });
      expect(aiRes.status).toBe(200);
      const aiRoots = await aiRes.json();
      expect(aiCalls).toBe(1);
      expect(aiRoots.source).toBe('ai_roots');
      expect(aiRoots.lemma).toBe('streetlamp');
      expect(aiRoots.etymology).toContain('Compound of street');
      expect(aiRoots.morphemes).toHaveLength(2);
      expect(aiRoots.siblings?.some((s: { word: string }) => s.word === 'streetlamp')).toBe(false);
      expect(
        aiRoots.siblings?.some(
          (s: { word: string; meaning: string }) => s.word === 'lantern' && s.meaning.length > 0
        )
      ).toBe(true);

      const dbRow = dbCtx.db
        .prepare('SELECT normalized_lemma, lemma, source FROM word_roots WHERE normalized_lemma = ?')
        .get('streetlamp') as { normalized_lemma: string; lemma: string; source: string } | undefined;
      expect(dbRow).toEqual({ normalized_lemma: 'streetlamp', lemma: 'streetlamp', source: 'ai' });

      const cachedRootsRes = await app.request('/api/analysis/word-roots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: 'streetlamps' })
      });
      expect(cachedRootsRes.status).toBe(200);
      const cachedRoots = await cachedRootsRes.json();
      expect(cachedRoots.source).toBe('ai_roots');
      expect(cachedRoots.lemma).toBe('streetlamp');
      expect(cachedRoots.etymology).toContain('Compound of street');
      expect(aiCalls).toBe(1);

      const lookupAfterRes = await app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: sentence.id,
          tokenIndex: targetIdx,
          preferWordOnly: true
        })
      });
      expect(lookupAfterRes.status).toBe(200);
      const lookupAfter = await lookupAfterRes.json();
      expect(lookupAfter.wordRoots?.source).toBe('ai_roots');
      expect(lookupAfter.wordRoots?.lemma).toBe('streetlamp');
      expect(lookupAfter.canAnalyzeRootsWithAi).toBe(false);
      expect(aiCalls).toBe(1);

      const saveWordAi = await app.request('/api/vocab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'streetlamps',
          lemma: 'streetlamp',
          kind: 'word',
          meaning: 'n. 路灯'
        })
      });
      expect(saveWordAi.status).toBe(201);
      const savedAi = await saveWordAi.json();
      expect(savedAi.item.wordRoots?.source).toBe('ai_roots');
      expect(savedAi.item.wordRoots?.lemma).toBe('streetlamp');

      const saveWordImport = await app.request('/api/vocab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'import',
          lemma: 'import',
          kind: 'word',
          meaning: 'v. 进口'
        })
      });
      expect(saveWordImport.status).toBe(201);

      const savePhrase = await app.request('/api/vocab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'move forward',
          lemma: 'move forward',
          kind: 'phrase',
          meaning: '推进'
        })
      });
      expect(savePhrase.status).toBe(201);

      const listRes = await app.request('/api/vocab');
      expect(listRes.status).toBe(200);
      const list = await listRes.json();
      const aiCard = list.items.find((i: { text: string }) => i.text === 'streetlamps');
      const importCard = list.items.find((i: { text: string }) => i.text === 'import');
      const phraseCard = list.items.find((i: { text: string }) => i.text === 'move forward');

      expect(aiCard.wordRoots?.source).toBe('ai_roots');
      expect(aiCard.wordRoots?.morphemes).toHaveLength(2);
      expect(importCard.wordRoots?.source).toBe('offline_roots');
      expect(importCard.wordRoots?.morphemes).toHaveLength(2);
      expect(phraseCard.wordRoots).toBeUndefined();
      expect(aiCalls).toBe(1);
    } finally {
      dbCtx.close();
    }
  });

  it('deduplicates concurrent AI word-root lookups and caches alias lemmas', async () => {
    let aiCalls = 0;
    const fetchImpl: typeof fetch = async () => {
      aiCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(
        JSON.stringify({
          model: 'mock',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  lemma: 'xyzzobase',
                  origins: ['Greek'],
                  etymology: 'Synthetic test etymology.',
                  morphemes: [{ part: 'xyzzo', kind: 'root', origin: 'Greek', meaning: 'test' }],
                  siblings: []
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const { dbCtx, services } = createTestEnv(fetchImpl);
    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 10000,
        concurrency: 2
      });

      const [r1, r2] = await Promise.all([
        services.wordRootsService.analyzeWithAi('xyzzovariant'),
        services.wordRootsService.analyzeWithAi('xyzzovariant')
      ]);
      expect(aiCalls).toBe(1);
      expect(r1.lemma).toBe('xyzzobase');
      expect(r2.lemma).toBe('xyzzobase');

      const cachedAgain = services.wordRootsService.lookupCachedOrOffline('xyzzovariant');
      expect(cachedAgain).not.toBeNull();
      expect(cachedAgain!.lemma).toBe('xyzzobase');
    } finally {
      dbCtx.close();
    }
  });
});
