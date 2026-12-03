import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';
import { VOCAB_ASSESSMENT_ITEMS } from '../lib/vocab-assessment.js';

function createMockStudioFetch(): typeof fetch {
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as {
      messages?: Array<{ role: string; content: string }>;
    };
    const sys = body.messages?.find((m) => m.role === 'system')?.content || '';
    const usr = body.messages?.find((m) => m.role === 'user')?.content || '';

    // 1) Batch chunk annotation call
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

    // 2) Continue novel chapter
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

    // 3) Create serialized novel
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

    // 4) Generate graded article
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

      // Simulate B2 learner: knows all A2/B1/B2, fuzzy on C1, unknown on C2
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

      // Seed a Phrasebook item to verify review phrase weaving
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

      // 1) Generate graded article with automatic chunk & phrase annotation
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

      const artCh = services.bookService.getChapterContent(artData.book.id, 0)!;
      expect(artCh.chapter.analysisStatus).toBe('done');
      expect(artCh.paragraphs[0].sentences[0].aiChunks?.length).toBeGreaterThanOrEqual(2);

      // 2) Create serialized novel -> Story Bible + Chapter 1 annotated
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

      // 3) Continue to Chapter 2 with custom plot hint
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

      // Creations list includes both article & novel
      const listRes = await app.request('/api/studio/creations');
      const listData = await listRes.json();
      expect(listData.creations).toHaveLength(2);
    } finally {
      dbCtx.close();
    }
  });
});
