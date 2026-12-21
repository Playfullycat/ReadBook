import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';
import { VOCAB_ASSESSMENT_ITEMS } from '../lib/vocab-assessment.js';
import { computeNovelVocabPlanBudget } from '../services/studio.service.js';

function createMockStudioFetch(): typeof fetch {
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as {
      messages?: Array<{ role: string; content: string }>;
    };
    const sys = body.messages?.find((m) => m.role === 'system')?.content || '';
    const usr = body.messages?.find((m) => m.role === 'user')?.content || '';

    if (usr.includes('Analyze these')) {
      const jsonStart = usr.lastIndexOf('\n[') + 1;
      const inputs = JSON.parse(usr.slice(jsonStart)) as Array<{ id: string; text: string }>;
      return new Response(
        JSON.stringify({
          model: 'mock-fast',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  sentences: inputs.map((s) => ({
                    id: s.id,
                    chunks: [
                      { text: s.text.split(' ').slice(0, 4).join(' '), role: '起首', gloss: '前半句' },
                      { text: s.text.split(' ').slice(4).join(' '), role: '主体', gloss: '后半句' }
                    ],
                    phrases: s.text.toLowerCase().includes('meeting group')
                      ? [
                          {
                            text: 'meeting group',
                            lemma: 'meeting group',
                            type: '复合名词短语',
                            meaning: '会议小组'
                          }
                        ]
                      : [],
                    translation: `中文：${s.text}`
                  }))
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (sys.includes('DO NOT write any chapter prose')) {
      return new Response(
        JSON.stringify({
          model: 'mock-strong',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: 'The Harbor Signal',
                  description: '一部两步法生成的海港悬疑连载总大纲。',
                  setting: 'Foggy northern port in autumn',
                  characters: [
                    { name: 'Iris', role: '主角', traits: '敏锐的灯塔记录员' },
                    { name: 'Bram', role: '搭档', traits: '熟悉航道日志的退休船长' }
                  ],
                  chapterPlans: [
                    {
                      chapter: 1,
                      title: 'Chapter 1: Signal in the Mist',
                      events: [
                        'Iris logs an unscheduled light signal across the bay.',
                        'She finds a waterproof pouch washed onto the breakwater.',
                        'Someone watches the lighthouse stairs from the pier.'
                      ]
                    },
                    {
                      chapter: 2,
                      title: 'Chapter 2: The Harbor Ledger',
                      events: [
                        'Iris visits Bram at the dry dock.',
                        'They match the pouch stamp to a vanished cargo vessel.',
                        'A harbor clerk warns them to stop asking questions.'
                      ]
                    }
                  ],
                  vocabSyllabus: [
                    { word: 'flicker', meaning: '闪烁', introduceChapter: 1, recycleChapters: [2] },
                    { word: 'breakwater', meaning: '防波堤', introduceChapter: 1, recycleChapters: [2] },
                    { word: 'manifest', meaning: '货单', introduceChapter: 2, recycleChapters: [] }
                  ],
                  nextPlotHooks: ['先展开海雾中的异常灯号', '聚焦防波堤拾获防水袋的瞬间']
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (sys.includes('continuing the serialized')) {
      return new Response(
        JSON.stringify({
          model: 'mock-strong',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  chapterTitle: 'Chapter 2: The Hidden Ledger',
                  paragraphs: [
                    'The next morning, Maya rejoined the meeting group to examine the encrypted notebook.',
                    'In light of the missing pages, they decided to move forward before dusk.'
                  ],
                  updatedSummary: 'Maya found the hidden ledger and shared clues with the meeting group.',
                  nextPlotHooks: ['潜入档案馆核对日期', '质问神秘资助人', '破解密码本最后一页']
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (sys.includes('serialized novel')) {
      return new Response(
        JSON.stringify({
          model: 'mock-strong',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: 'The Quiet Archive',
                  description: '一部关于旧图书馆秘密笔记的悬疑分级连载。',
                  setting: 'Autumn in coastal Edinburgh',
                  characters: [
                    { name: 'Maya', role: '主角', traits: '细心的档案修复师' },
                    { name: 'Liam', role: '搭档', traits: '擅长推理的历史记者' }
                  ],
                  outline: ['Chapter 1: Strange Note', 'Chapter 2: Hidden Ledger'],
                  chapterTitle: 'Chapter 1: A Strange Note',
                  paragraphs: [
                    'Rain tapped against the tall windows as the meeting group sorted old manuscripts.',
                    'Maya discovered a folded letter tucked inside an unmarked diary.'
                  ],
                  storySummary: 'Maya discovered a mysterious letter during a rainy evening archive session.',
                  nextPlotHooks: ['顺着信封邮戳追查寄件人', '把信件展示给搭档 Liam', '独自重返地下书库']
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        model: 'mock-strong',
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: 'How Deep Focus Reshapes Work',
                description: '一篇围绕深度专注与协作的 B2 分级文章。',
                paragraphs: [
                  'Every Tuesday afternoon, the meeting group gathered without laptops to solve one core problem.',
                  'In the long run, uninterrupted thinking helped them come up with clearer designs.'
                ]
              })
            }
          }
        ]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
}

describe('Stage 6: Vocab Quick Assessment & AI Studio (Articles + Serialized Novels)', () => {
  it('scores the 2-minute vocabulary assessment and updates vocabProfile', async () => {
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app } = createAppWithServices({ config, dbCtx });

    try {
      const wordsRes = await app.request('/api/studio/assessment/words');
      expect(wordsRes.status).toBe(200);
      const { items } = await wordsRes.json();
      expect(items).toHaveLength(25);

      const answers = VOCAB_ASSESSMENT_ITEMS.map((item) => ({
        id: item.id,
        known:
          item.cefr === 'A2' || item.cefr === 'B1' || item.cefr === 'B2'
            ? ('known' as const)
            : item.cefr === 'C1'
              ? ('fuzzy' as const)
              : ('unknown' as const)
      }));

      const scoreRes = await app.request('/api/studio/assessment/score', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers, applyToProfile: true })
      });
      expect(scoreRes.status).toBe(200);
      const data = await scoreRes.json();
      expect(data.result.estimatedVocabSize).toBeGreaterThanOrEqual(7000);
      expect(['B2', 'C1']).toContain(data.result.recommendedCefr);
      expect(data.vocabProfile.vocabSize).toBe(data.result.estimatedVocabSize);
    } finally {
      dbCtx.close();
    }
  });

  it('generates an annotated graded article and a multi-chapter serialized novel with Story Bible continuity', async () => {
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({
      config,
      dbCtx,
      fetchImpl: createMockStudioFetch()
    });

    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-mock',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 20000,
        concurrency: 2
      });

      services.vocabService.createOrUpsertItem({
        text: 'meeting group',
        lemma: 'meeting group',
        kind: 'phrase',
        meaning: '会议小组',
        phonetic: '',
        note: '',
        contextSentence: '',
        bookId: null,
        chapterId: null
      });

      const artRes = await app.request('/api/studio/articles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: 'Deep focus in modern teams',
          style: 'editorial',
          wordCount: 300,
          cefrLevel: 'B2',
          vocabSize: 6500,
          includeReviewPhrases: true,
          annotateChunks: true
        })
      });
      expect(artRes.status).toBe(201);
      const artData = await artRes.json();
      expect(artData.book.sourceType).toBe('ai_article');
      expect(artData.book.levelTag).toBe('B2 · 6500词');
      expect(artData.usedReviewPhrases).toContain('meeting group');
      expect(artData.annotationQueued).toBe(true);

      await services.preprocessService.waitForIdle();
      const artCh = services.bookService.getChapterContent(artData.book.id, 0)!;
      expect(artCh.chapter.analysisStatus).toBe('done');
      expect(artCh.paragraphs[0].sentences[0].aiChunks?.length).toBeGreaterThanOrEqual(2);

      const novelRes = await app.request('/api/studio/novels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          genre: 'mystery',
          premise: 'An archivist finds a coded diary in Edinburgh',
          targetChapters: 5,
          wordsPerChapter: 400,
          cefrLevel: 'B1',
          vocabSize: 4500,
          annotateChunks: true
        })
      });
      expect(novelRes.status).toBe(201);
      const novelData = await novelRes.json();
      expect(novelData.book.sourceType).toBe('ai_novel');
      expect(novelData.book.storyBible.characters).toHaveLength(2);
      expect(novelData.book.storyBible.nextPlotHooks).toHaveLength(3);

      const contRes = await app.request(`/api/studio/novels/${novelData.book.id}/next-chapter`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          directionHint: '把信件展示给搭档 Liam',
          annotateChunks: true
        })
      });
      expect(contRes.status).toBe(201);
      const contData = await contRes.json();
      expect(contData.newChapterIndex).toBe(1);
      expect(contData.book.totalChapters).toBe(2);
      expect(contData.book.chapters[1].title).toBe('Chapter 2: The Hidden Ledger');
      expect(contData.book.storyBible.storySummary).toContain('hidden ledger');

      const listRes = await app.request('/api/studio/creations');
      const listData = await listRes.json();
      expect(listData.creations).toHaveLength(2);
      await services.preprocessService.waitForIdle();
    } finally {
      dbCtx.close();
    }
  });

  it('computes adaptive spaced-repetition vocab budgets and creates a live Master Outline then writes Chapter 1', async () => {
    expect(computeNovelVocabPlanBudget(6, 500)).toEqual({
      perChapterNew: 8,
      perChapterRecycle: 5,
      totalCoreWords: 48,
      perChapterTotalMin: 12,
      perChapterTotalMax: 15
    });
    expect(computeNovelVocabPlanBudget(10, 500)).toEqual({
      perChapterNew: 8,
      perChapterRecycle: 5,
      totalCoreWords: 80,
      perChapterTotalMin: 12,
      perChapterTotalMax: 15
    });
    expect(computeNovelVocabPlanBudget(12, 600)).toEqual({
      perChapterNew: 9,
      perChapterRecycle: 5,
      totalCoreWords: 108,
      perChapterTotalMin: 13,
      perChapterTotalMax: 16
    });

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({
      config,
      dbCtx,
      fetchImpl: createMockStudioFetch()
    });

    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.mock.local/v1',
        apiKey: 'sk-mock',
        fastModel: 'mock-fast',
        strongModel: 'mock-strong',
        timeoutMs: 20000,
        concurrency: 2
      });

      const outlineRes = await app.request('/api/studio/novels/outline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          genre: 'mystery',
          premise: 'A lighthouse keeper intercepts an unscheduled harbor signal',
          targetChapters: 2,
          wordsPerChapter: 500,
          cefrLevel: 'B1',
          vocabSize: 4500
        })
      });
      expect(outlineRes.status).toBe(201);
      const outlineData = await outlineRes.json();
      expect(outlineData.book.totalChapters).toBe(0);
      expect(outlineData.book.storyBible.chapterPlans).toHaveLength(2);
      expect(outlineData.book.storyBible.vocabSyllabus).toHaveLength(3);

      const ch1Res = await app.request(`/api/studio/novels/${outlineData.book.id}/next-chapter`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          directionHint: '先展开海雾中的异常灯号',
          annotateChunks: true
        })
      });
      expect(ch1Res.status).toBe(201);
      const ch1Data = await ch1Res.json();
      expect(ch1Data.newChapterIndex).toBe(0);
      expect(ch1Data.book.totalChapters).toBe(1);
      await services.preprocessService.waitForIdle();
    } finally {
      dbCtx.close();
    }
  });
});
