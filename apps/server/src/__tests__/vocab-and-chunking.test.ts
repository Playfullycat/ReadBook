import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';
import { evaluateChunkSplits } from '../lib/chunk-critique.js';
import { tokenizeSentence } from '../lib/text-parser.js';
import { computeSm2Schedule } from '../services/vocab.service.js';

describe('Stage 4: Manual Chunking Critique & SM-2 Phrasebook APIs', () => {
  it('flags broken multi-word phrases such as splitting "meeting / group"', () => {
    const tokens = tokenizeSentence('The meeting group decided to move forward at once.');
    // tokens: 0:The, 1:meeting, 2:group, 3:decided, 4:to, 5:move, 6:forward, 7:at, 8:once, 9:.
    const aiChunks = [
      { start: 0, end: 2 },
      { start: 3, end: 6 },
      { start: 7, end: 9 }
    ];
    // User splits at 1 ("The meeting / group ...") -> breaks "meeting group"!
    const badUserChunks = [
      { start: 0, end: 1 },
      { start: 2, end: 6 },
      { start: 7, end: 9 }
    ];

    const res = evaluateChunkSplits({
      tokens,
      userChunks: badUserChunks,
      aiChunks,
      phrases: [
        {
          start: 1,
          end: 2,
          text: 'meeting group',
          lemma: 'meeting group',
          type: '复合名词短语',
          meaning: '会议小组'
        }
      ]
    });

    expect(res.brokenPhrases).toHaveLength(1);
    expect(res.brokenPhrases[0].phrase).toBe('meeting group');
    expect(res.diffs.some((d) => d.splitAfter === 1 && d.status === 'breaks_phrase')).toBe(true);
    expect(res.score).toBeLessThan(85);
  });

  it('persists manual user chunks, switches active source, and critiques splits via API', async () => {
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({ config, dbCtx });

    try {
      const book = services.bookService.importText({
        title: 'Chunk Editing Test',
        author: 'Tester',
        description: '',
        sourceType: 'paste',
        preprocessMode: 'none',
        preprocessScope: 'all',
        preprocessChapterCount: 1,
        content: 'The meeting group decided to move forward with the plan.'
      });

      const ch = services.bookService.getChapterContent(book.id, 0)!;
      const sent = ch.paragraphs[0].sentences[0];

      // Save custom user splits after token 2 ("The meeting group /") and token 6 ("decided to move forward /")
      const saveRes = await app.request(`/api/analysis/sentence/${sent.id}/user-chunks`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ splitIndices: [2, 6] })
      });
      expect(saveRes.status).toBe(200);
      const saved = await saveRes.json();
      expect(saved.sentence.activeChunkSource).toBe('user');
      expect(saved.sentence.userChunks).toHaveLength(3);

      // Critique with a deliberately broken split inside "meeting / group" (splitAfter = 1)
      const critRes = await app.request(`/api/analysis/sentence/${sent.id}/critique-chunks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ splitIndices: [1, 6] })
      });
      expect(critRes.status).toBe(200);
      const critique = await critRes.json();
      expect(critique.brokenPhrases.some((b: { phrase: string }) => b.phrase === 'meeting group')).toBe(true);

      // Switch back to AI source and reset user chunks
      const resetRes = await app.request(`/api/analysis/sentence/${sent.id}/chunk-source`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'ai', resetUser: true })
      });
      expect(resetRes.status).toBe(200);
      const resetData = await resetRes.json();
      expect(resetData.sentence.activeChunkSource).toBe('ai');
      expect(resetData.sentence.userChunks).toBeNull();
    } finally {
      dbCtx.close();
    }
  });

  it('manages Phrasebook items with deduplication, source joins, and SM-2 spaced repetition', async () => {
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({ config, dbCtx });

    try {
      const book = services.bookService.seedSampleBook();
      const chapter = book.chapters[0];

      // Create phrase item
      const createRes = await app.request('/api/vocab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'meeting group',
          lemma: 'meeting group',
          kind: 'phrase',
          meaning: '会议小组',
          note: '整体记忆',
          contextSentence: 'Every Monday morning, the meeting group gathered around the oak table.',
          bookId: book.id,
          chapterId: chapter.id
        })
      });
      expect(createRes.status).toBe(201);
      const created = await createRes.json();
      expect(created.alreadyExisted).toBe(false);
      expect(created.item.bookTitle).toBe('From Word-by-Word to Chunk Reading');
      expect(created.item.chapterIndex).toBe(0);

      // Upsert same phrase in same book deduplicates cleanly
      const dupRes = await app.request('/api/vocab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'Meeting Group',
          kind: 'phrase',
          meaning: '会议小组；讨论组',
          bookId: book.id,
          chapterId: chapter.id
        })
      });
      expect(dupRes.status).toBe(200);
      const dup = await dupRes.json();
      expect(dup.alreadyExisted).toBe(true);
      expect(dup.item.id).toBe(created.item.id);
      expect(dup.item.meaning).toBe('会议小组；讨论组');

      // Review item with quality=3 (Good) -> advances SM-2 interval & mastery
      const revRes = await app.request(`/api/vocab/${created.item.id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quality: 3 })
      });
      expect(revRes.status).toBe(200);
      const revData = await revRes.json();
      expect(revData.item.srsRepetitions).toBe(1);
      expect(revData.item.srsIntervalDays).toBe(1);
      expect(revData.item.masteryLevel).toBe(1);

      // Verify SM-2 pure schedule progression (rep 1 -> 6 days, easy -> ease boost)
      const secondGood = computeSm2Schedule(
        { repetitions: 1, ease: 2.5, intervalDays: 1, masteryLevel: 1 },
        3
      );
      expect(secondGood.intervalDays).toBe(6);
      expect(secondGood.repetitions).toBe(2);

      // Filter list & delete
      const listRes = await app.request('/api/vocab?q=meeting&kind=phrase');
      const listData = await listRes.json();
      expect(listData.items).toHaveLength(1);
      expect(listData.stats.phraseCount).toBe(1);

      const delRes = await app.request(`/api/vocab/${created.item.id}`, { method: 'DELETE' });
      expect(delRes.status).toBe(200);
      const after = await (await app.request('/api/vocab')).json();
      expect(after.items).toHaveLength(0);
    } finally {
      dbCtx.close();
    }
  });

  it('caps SM-2 intervals across consecutive Easy reviews, sanitizes non-finite state, and nullifies stale book/chapter IDs', async () => {
    let state = { repetitions: 0, ease: 2.5, intervalDays: 1, masteryLevel: 0 };
    for (let i = 0; i < 15; i++) {
      const next = computeSm2Schedule(state, 4);
      expect(Number.isFinite(next.intervalDays)).toBe(true);
      expect(next.intervalDays).toBeLessThanOrEqual(3650);
      expect(next.nextReviewAtSql).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      state = next;
    }

    const sanitized = computeSm2Schedule(
      { repetitions: Number.NaN, ease: Number.POSITIVE_INFINITY, intervalDays: Number.NaN, masteryLevel: -2 },
      3
    );
    expect(sanitized.ease).toBe(2.5);
    expect(sanitized.intervalDays).toBe(1);
    expect(sanitized.repetitions).toBe(1);

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app } = createAppWithServices({ config, dbCtx });
    try {
      const res = await app.request('/api/vocab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'stale ref phrase',
          kind: 'phrase',
          meaning: '失效关联测试',
          bookId: 'missing-book-id',
          chapterId: 'missing-chapter-id'
        })
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.item.bookId).toBeNull();
      expect(body.item.chapterId).toBeNull();
    } finally {
      dbCtx.close();
    }
  });
});
