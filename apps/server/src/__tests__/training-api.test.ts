import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';

describe('Stage 5: Pre-Reading Warm-up & Daily Chunk Training APIs', () => {
  it('builds a chapter-specific pre-reading workout, evaluates slash drill, and marks chapter preReadingDone on completion', async () => {
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({ config, dbCtx });

    try {
      const book = services.bookService.seedSampleBook();
      const chapterId = book.chapters[0].id;

      // Build pre-reading workout for Chapter 0 (works cleanly even without AI key via local fallback!)
      const planRes = await app.request(`/api/training/pre-reading/${book.id}/0?duration=3`);
      expect(planRes.status).toBe(200);
      const { plan } = await planRes.json();
      expect(plan.kind).toBe('pre_reading');
      expect(plan.phrases.length).toBeGreaterThanOrEqual(2);
      expect(plan.slashItems.length).toBeGreaterThanOrEqual(2);
      expect(plan.pacer.chunks.length).toBeGreaterThanOrEqual(5);
      expect(plan.pacer.totalWords).toBeGreaterThan(40);

      // Evaluate a slash drill answer
      const item = plan.slashItems[0];
      const evalRes = await app.request('/api/training/evaluate-slash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tokens: item.tokens,
          userSplits: item.aiChunks.slice(0, -1).map((c: { end: number }) => c.end),
          aiChunks: item.aiChunks,
          phrases: item.phrases
        })
      });
      expect(evalRes.status).toBe(200);
      const { evaluation } = await evalRes.json();
      expect(evaluation.score).toBeGreaterThanOrEqual(90);

      // Complete pre-reading session -> sets pre_reading_done=1 and updates overview
      const compRes = await app.request('/api/training/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'pre_reading',
          bookId: book.id,
          chapterId,
          durationSec: 175,
          wpmScore: 220,
          chunkAccuracy: 92,
          phrasesReviewed: 5
        })
      });
      expect(compRes.status).toBe(201);
      const compData = await compRes.json();
      expect(compData.overview.completedToday).toBe(true);
      expect(compData.overview.currentStreak).toBe(1);
      expect(compData.overview.avgWpm).toBe(220);

      const chAfter = services.bookService.getChapterContent(book.id, 0)!;
      expect(chAfter.chapter.preReadingDone).toBe(true);
    } finally {
      dbCtx.close();
    }
  });

  it('builds a daily workout combining SRS phrasebook items and supports AI-generated daily passages', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: 'mock-fast',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: 'Morning Focus in Chunks',
                  paragraphs: [
                    [
                      {
                        text: 'The meeting group started early to move forward with the daily plan.',
                        chunks: [
                          { text: 'The meeting group', role: '主语', gloss: '这个会议小组' },
                          { text: 'started early', role: '动作', gloss: '早早开始' },
                          { text: 'to move forward with the daily plan.', role: '目的', gloss: '以推进每日计划。' }
                        ],
                        phrases: [
                          {
                            text: 'meeting group',
                            lemma: 'meeting group',
                            type: '复合名词短语',
                            meaning: '会议小组'
                          }
                        ],
                        translation: '会议小组一早就开始推进当天的计划。'
                      },
                      {
                        text: 'In light of past delays, they kept every update concise.',
                        chunks: [
                          { text: 'In light of past delays,', role: '原因状语', gloss: '鉴于过去的延误，' },
                          { text: 'they kept every update concise.', role: '主干', gloss: '他们让每次汇报保持简练。' }
                        ],
                        phrases: [
                          {
                            text: 'In light of',
                            lemma: 'in light of',
                            type: '介词短语',
                            meaning: '鉴于；考虑到'
                          }
                        ],
                        translation: '鉴于此前的延误，他们让每次更新都简明扼要。'
                      },
                      {
                        text: 'At the end of the day, steady focus always pays off.',
                        chunks: [
                          { text: 'At the end of the day,', role: '总结状语', gloss: '归根结底，' },
                          { text: 'steady focus', role: '主语', gloss: '稳定的专注' },
                          { text: 'always pays off.', role: '谓语', gloss: '总会有回报。' }
                        ],
                        phrases: [],
                        translation: '归根结底，稳定的专注总会有回报。'
                      }
                    ]
                  ]
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({ config, dbCtx, fetchImpl: mockFetch });

    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-mock',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 15000,
        concurrency: 2
      });

      // Add a due Phrasebook item
      services.vocabService.createOrUpsertItem({
        text: 'meeting group',
        lemma: 'meeting group',
        kind: 'phrase',
        meaning: '会议小组',
        phonetic: '',
        note: '',
        contextSentence: 'The meeting group gathered.',
        bookId: null,
        chapterId: null
      });

      const dailyRes = await app.request('/api/training/daily/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useAiPassage: true, durationMinutes: 3 })
      });
      expect(dailyRes.status).toBe(200);
      const { plan } = await dailyRes.json();
      expect(plan.kind).toBe('daily');
      expect(plan.pacer.title).toBe('Morning Focus in Chunks');
      expect(plan.phrases.some((p: { source: string; text: string }) => p.source === 'vocab_srs' && p.text === 'meeting group')).toBe(true);
      expect(plan.slashItems.length).toBe(3);

      // Overview returns 30 calendar days
      const ovRes = await app.request('/api/training/overview');
      expect(ovRes.status).toBe(200);
      const ov = await ovRes.json();
      expect(ov.recentDays).toHaveLength(30);
      expect(ov.dueVocabCount).toBe(1);
    } finally {
      dbCtx.close();
    }
  });
});
