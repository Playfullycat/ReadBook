import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  ChapterWebImportResponse,
  ChapterWebPromptResponse,
  PhraseLookupResponse,
  PreprocessSseEvent,
  StudioWebImportResponse,
  StudioWebPromptResponse
} from '@readbook/shared';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';

function createZeroKeyTestHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-webai-'));
  const config = loadConfig({
    dataDir: tmpDir,
    dbPath: ':memory:',
    envAuthPassword: null
  });
  const dbCtx = createDatabase(':memory:');
  let outboundFetchCount = 0;

  const fetchImpl: typeof fetch = async (url) => {
    outboundFetchCount += 1;
    throw new Error(`Unexpected outbound fetch in zero-key Web AI mode: ${String(url)}`);
  };

  const created = createAppWithServices({
    config,
    dbCtx,
    fetchImpl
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

describe('Zero-API-Key Web AI Prompt Export & Pasted JSON Import Bridge', () => {
  it('exports chapter web prompt, imports partial out-of-order fenced reply with <think>, re-exports only remaining ordinal, and serves 0-network phrase lookup', async () => {
    const harness = createZeroKeyTestHarness();
    const sseEvents: PreprocessSseEvent[] = [];
    const unsubscribe = harness.services.preprocessService.subscribe((ev) => {
      sseEvents.push(ev);
    });

    try {
      const settingsRes = await harness.app.request('/api/settings');
      expect(settingsRes.status).toBe(200);
      const settingsBody = await settingsRes.json();
      expect(settingsBody.ai.hasApiKey).toBe(false);

      const sentencesText = [
        'The meeting group decided to move forward quickly.',
        'Clara reviewed the hidden ledger before dawn.',
        'Liam took notes during the morning briefing.',
        'They double checked every timestamp on the page.',
        'By noon, the archive team had solved the puzzle.'
      ];

      const importBookRes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Web Bridge Chapter Test',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: sentencesText.join(' ')
        })
      });
      expect(importBookRes.status).toBe(201);
      const { book } = await importBookRes.json();

      const promptRes1 = await harness.app.request('/api/analysis/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          onlyPending: true,
          packetSize: 10
        })
      });
      expect(promptRes1.status).toBe(200);
      const promptData1 = (await promptRes1.json()) as ChapterWebPromptResponse;
      expect(promptData1.totalSentencesInChapter).toBe(5);
      expect(promptData1.targetSentenceCount).toBe(5);
      expect(promptData1.packets).toHaveLength(1);
      expect(promptData1.packets[0].sentenceCount).toBe(5);
      expect(promptData1.packets[0].sentenceOrdinals).toEqual([0, 1, 2, 3, 4]);
      for (const sText of sentencesText) {
        expect(promptData1.packets[0].prompt).toContain(sText);
      }

      const partialChatReply = `<think>先对 5 个句子切分意群并提取高频词组...</think>
好的，结果如下：
\`\`\`json
{
  "s": [
    {
      "id": "4",
      "c": [["By noon,", "到中午时", "状语"], ["the archive team", "档案团队", "主语"], ["had solved the puzzle.", "已经解开了谜团", "谓语"]],
      "p": [["archive team", "档案团队", "复合名词"]],
      "t": "到中午时，档案团队已经解开了谜团。"
    },
    {
      "id": "0",
      "c": [["The meeting group", "这个会议小组", "主语"], ["decided to move forward quickly.", "决定迅速向前推进", "谓语"]],
      "p": [["meeting group", "会议小组", "复合名词"], ["move forward", "迅速向前推进", "动词短语"]],
      "t": "这个会议小组决定迅速向前推进。"
    },
    {
      "id": "3",
      "c": [["They double checked", "他们仔细核对了", "主谓"], ["every timestamp on the page.", "页面上的每个时间戳", "宾语"]],
      "p": [["double checked", "仔细核对", "动词短语"]],
      "t": "他们仔细核对了页面上的每个时间戳。"
    },
    {
      "id": "1",
      "c": [["Clara reviewed", "克拉拉审阅了", "主谓"], ["the hidden ledger before dawn.", "黎明前的隐藏账本", "宾状"]],
      "p": [["hidden ledger", "隐藏账本", "复合名词"]],
      "t": "黎明前克拉拉审阅了那本隐藏账本。"
    }
  ]
}
\`\`\`
希望对你有帮助！`;

      const importRes1 = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          sentenceIds: promptData1.packets[0].sentenceIds,
          rawResponse: partialChatReply
        })
      });
      expect(importRes1.status).toBe(200);
      const importData1 = (await importRes1.json()) as ChapterWebImportResponse;
      expect(importData1.importedCount).toBe(4);
      expect(importData1.remainingPendingInChapter).toBe(1);
      expect(importData1.chapterStatus).toBe('partial');

      const promptRes2 = await harness.app.request('/api/analysis/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          onlyPending: true,
          packetSize: 10
        })
      });
      expect(promptRes2.status).toBe(200);
      const promptData2 = (await promptRes2.json()) as ChapterWebPromptResponse;
      expect(promptData2.targetSentenceCount).toBe(1);
      expect(promptData2.packets).toHaveLength(1);
      expect(promptData2.packets[0].sentenceOrdinals).toEqual([2]);
      expect(promptData2.packets[0].prompt).toContain('"id":"2"');
      expect(promptData2.packets[0].prompt).toContain(sentencesText[2]);

      const bareArrayReply = JSON.stringify([
        {
          id: '2',
          c: [
            ['Liam took notes', '利亚姆做着笔记', '主谓'],
            ['during the morning briefing.', '在晨会简报期间', '状语']
          ],
          p: [['took notes', '做笔记', '动词短语']],
          t: '利亚姆在晨会简报期间做了笔记。'
        }
      ]);

      const importRes2 = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          sentenceIds: promptData2.packets[0].sentenceIds,
          rawResponse: bareArrayReply
        })
      });
      expect(importRes2.status).toBe(200);
      const importData2 = (await importRes2.json()) as ChapterWebImportResponse;
      expect(importData2.importedCount).toBe(1);
      expect(importData2.remainingPendingInChapter).toBe(0);
      expect(importData2.chapterStatus).toBe('done');
      expect(sseEvents.some((ev) => ev.type === 'chapter_updated' && ev.analysisStatus === 'done')).toBe(true);

      const chRes = await harness.app.request(`/api/books/${book.id}/chapters/0`);
      const chBody = await chRes.json();
      const s0 = chBody.paragraphs[0].sentences[0];
      const moveIdx = s0.tokens.findIndex((t: string) => t.toLowerCase() === 'move');
      expect(moveIdx).toBeGreaterThanOrEqual(0);

      const lookupRes = await harness.app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: s0.id,
          tokenIndex: moveIdx
        })
      });
      expect(lookupRes.status).toBe(200);
      const lookupData = (await lookupRes.json()) as PhraseLookupResponse;
      expect(lookupData.source).toBe('preprocessed');
      expect(lookupData.matchedType).toBe('phrase');
      expect(lookupData.text.toLowerCase()).toBe('move forward');
      expect(lookupData.meaning).toBe('迅速向前推进');
      expect(harness.getOutboundFetchCount()).toBe(0);
    } finally {
      unsubscribe();
      harness.cleanup();
    }
  });

  it('resolves uniform 1-based renumbered IDs onto sentenceIds[0..N-1] and rejects unrelated or mismatched JSON with HTTP 400', async () => {
    const harness = createZeroKeyTestHarness();

    try {
      const importBookRes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Ordinal Fallback Test',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: [
            'First sentence stays untouched.',
            'Second sentence stays untouched too.',
            'Third sentence tests first renumbered slot.',
            'Fourth sentence tests second renumbered slot.'
          ].join(' ')
        })
      });
      const { book } = await importBookRes.json();
      const chBefore = await (await harness.app.request(`/api/books/${book.id}/chapters/0`)).json();
      const allSents = chBefore.paragraphs[0].sentences;
      expect(allSents).toHaveLength(4);

      const unrelatedRes = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          sentenceIds: [allSents[2].id, allSents[3].id],
          rawResponse: '{"hello":"world"}'
        })
      });
      expect(unrelatedRes.status).toBe(400);
      const unrelatedErr = await unrelatedRes.json();
      expect(typeof unrelatedErr.error).toBe('string');
      expect(unrelatedErr.error.length).toBeGreaterThan(2);

      const outOfRangeRes = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          sentenceIds: [allSents[2].id],
          rawResponse: JSON.stringify({
            s: [{ id: '99', c: [['Third sentence', '错误映射', '主语']], p: [], t: '不应匹配' }]
          })
        })
      });
      expect(outOfRangeRes.status).toBe(400);

      const oneBasedRes = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          sentenceIds: [allSents[2].id, allSents[3].id],
          rawResponse: JSON.stringify({
            s: [
              {
                id: '1',
                c: [['Third sentence', '第三句'], ['tests first renumbered slot.', '测试一号槽位']],
                p: [],
                t: '第三句测试了一号重编号槽位。'
              },
              {
                id: '2',
                c: [['Fourth sentence', '第四句'], ['tests second renumbered slot.', '测试二号槽位']],
                p: [],
                t: '第四句测试了二号重编号槽位。'
              }
            ]
          })
        })
      });
      expect(oneBasedRes.status).toBe(200);
      const oneBasedBody = (await oneBasedRes.json()) as ChapterWebImportResponse;
      expect(oneBasedBody.importedCount).toBe(2);
      expect(oneBasedBody.remainingPendingInChapter).toBe(2);

      const chAfter = await (await harness.app.request(`/api/books/${book.id}/chapters/0`)).json();
      const updatedSents = chAfter.paragraphs[0].sentences;
      expect(updatedSents[0].analyzedLevel).toBe('none');
      expect(updatedSents[1].analyzedLevel).toBe('none');
      expect(updatedSents[2].translation).toBe('第三句测试了一号重编号槽位。');
      expect(updatedSents[3].translation).toBe('第四句测试了二号重编号槽位。');

      const crossPacketRes = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: book.id,
          chapterIndex: 0,
          mode: 'standard',
          sentenceIds: [allSents[2].id, allSents[3].id],
          rawResponse: JSON.stringify({
            s: [
              { id: '0', c: [['First sentence', '第一句'], ['stays untouched.', '跨包补齐']], p: [], t: '第一句通过章节序号兜底导入。' },
              { id: '1', c: [['Second sentence', '第二句'], ['stays untouched too.', '跨包补齐']], p: [], t: '第二句通过章节序号兜底导入。' }
            ]
          })
        })
      });
      expect(crossPacketRes.status).toBe(200);
      const crossPacketBody = (await crossPacketRes.json()) as ChapterWebImportResponse;
      expect(crossPacketBody.importedCount).toBe(2);
      expect(crossPacketBody.remainingPendingInChapter).toBe(0);
      expect(crossPacketBody.chapterStatus).toBe('done');

      const chFinal = await (await harness.app.request(`/api/books/${book.id}/chapters/0`)).json();
      const finalSents = chFinal.paragraphs[0].sentences;
      expect(finalSents[0].translation).toBe('第一句通过章节序号兜底导入。');
      expect(finalSents[1].translation).toBe('第二句通过章节序号兜底导入。');
      expect(finalSents[2].translation).toBe('第三句测试了一号重编号槽位。');
      expect(finalSents[3].translation).toBe('第四句测试了二号重编号槽位。');

      const notFoundRes = await harness.app.request('/api/analysis/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: 'non-existent-book',
          chapterIndex: 0,
          mode: 'standard'
        })
      });
      expect(notFoundRes.status).toBe(404);

      const secondBookRes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Failed Job Dismiss Test',
          sourceType: 'paste',
          preprocessMode: 'standard',
          content: 'One pending sentence without an API key configured.'
        })
      });
      const secondBook = (await secondBookRes.json()).book;
      await harness.services.preprocessService.waitForIdle();
      const jobsBefore = harness.services.preprocessService.listJobs(secondBook.id);
      expect(jobsBefore[0]?.status).toBe('failed');

      const cancelFailedRes = await harness.app.request(
        `/api/preprocess/jobs/${jobsBefore[0].id}/cancel`,
        { method: 'POST' }
      );
      expect(cancelFailedRes.status).toBe(200);
      const cancelledBody = await cancelFailedRes.json();
      expect(cancelledBody.job.status).toBe('cancelled');
      const refreshedSecondBook = await (
        await harness.app.request(`/api/books/${secondBook.id}`)
      ).json();
      expect(refreshedSecondBook.preprocessStatus).toBe('none');
      expect(harness.getOutboundFetchCount()).toBe(0);
    } finally {
      harness.cleanup();
    }
  });

  it('supports zero-key Studio web prompt & import across graded articles, novel creation, and Story Bible chapter continuation', async () => {
    const harness = createZeroKeyTestHarness();

    try {
      const vocabRes = await harness.app.request('/api/vocab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: 'break the ice',
          lemma: 'break the ice',
          kind: 'phrase',
          meaning: '打破僵局'
        })
      });
      expect(vocabRes.status).toBe(201);

      const articleTask = {
        kind: 'article' as const,
        params: {
          topic: 'First day leading a remote design workshop',
          style: 'story' as const,
          wordCount: 350,
          cefrLevel: 'B2' as const,
          vocabSize: 6000,
          includeReviewPhrases: true,
          annotateChunks: true
        }
      };

      const artPromptRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(articleTask)
      });
      expect(artPromptRes.status).toBe(200);
      const artPromptData = (await artPromptRes.json()) as StudioWebPromptResponse;
      expect(artPromptData.kind).toBe('article');
      expect(artPromptData.targetReviewPhrases).toContain('break the ice');
      expect(artPromptData.prompt).toContain('break the ice');
      expect(artPromptData.prompt).toContain('CEFR Level: B2');

      const artImportRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: articleTask,
          rawResponse: `Here is your custom graded article:\n\`\`\`json\n${JSON.stringify({
            title: 'Warming Up the Screen',
            description: '远程工作坊开场的 B2 分级故事。',
            paragraphs: [
              'Elena shared an embarrassing travel photo to break the ice before the sprint critique began.',
              'Within five minutes, every designer on the call leaned in and contributed candid ideas.'
            ]
          })}\n\`\`\``
        })
      });
      expect(artImportRes.status).toBe(201);
      const artImportData = (await artImportRes.json()) as StudioWebImportResponse;
      expect(artImportData.kind).toBe('article');
      expect(artImportData.chapterIndex).toBe(0);
      expect(artImportData.book.sourceType).toBe('ai_article');
      expect(artImportData.usedReviewPhrases).toContain('break the ice');

      const novelCreateTask = {
        kind: 'novel_create' as const,
        params: {
          genre: 'mystery' as const,
          premise: 'A clockmaker discovers a map hidden inside a brass pendulum',
          targetChapters: 4,
          wordsPerChapter: 450,
          cefrLevel: 'B1' as const,
          vocabSize: 4500,
          includeReviewPhrases: true,
          annotateChunks: true
        }
      };

      const novelPromptRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(novelCreateTask)
      });
      expect(novelPromptRes.status).toBe(200);

      const novelImportRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: novelCreateTask,
          rawResponse: JSON.stringify({
            title: 'The Brass Pendulum',
            description: '钟表匠与黄铜钟摆暗图的悬疑连载。',
            setting: 'Foggy harbor town in 1924',
            characters: [
              { name: 'Arthur', role: '主角', traits: '沉稳敏锐的钟表匠' },
              { name: 'Nora', role: '搭档', traits: '熟悉海港档案的绘图师' }
            ],
            outline: ['Chapter 1: The Hollow Pendulum', 'Chapter 2: Dockside Coordinates'],
            chapterTitle: 'Chapter 1: The Hollow Pendulum',
            paragraphs: [
              'Arthur offered hot tea to break the ice when the nervous courier arrived at midnight.',
              'Inside the hollow brass pendulum lay a waterproof chart pointing toward Pier Nine.'
            ],
            storySummary: 'Arthur found a waterproof chart pointing toward Pier Nine inside a brass pendulum.',
            nextPlotHooks: ['趁雾夜前往九号码头', '请绘图师 Nora 辨认墨迹', '追踪午夜信使的去向']
          })
        })
      });
      expect(novelImportRes.status).toBe(201);
      const novelImportData = (await novelImportRes.json()) as StudioWebImportResponse;
      expect(novelImportData.book.sourceType).toBe('ai_novel');
      expect(novelImportData.book.storyBible?.characters).toHaveLength(2);
      expect(novelImportData.book.storyBible?.outline).toHaveLength(2);
      expect(novelImportData.book.storyBible?.nextPlotHooks).toHaveLength(3);

      const continueTask = {
        kind: 'novel_continue' as const,
        bookId: novelImportData.book.id,
        params: {
          directionHint: '请绘图师 Nora 辨认墨迹',
          annotateChunks: true
        }
      };

      const contPromptRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(continueTask)
      });
      expect(contPromptRes.status).toBe(200);
      const contPromptData = (await contPromptRes.json()) as StudioWebPromptResponse;
      expect(contPromptData.nextChapterNumber).toBe(2);
      expect(contPromptData.prompt).toContain('Story Bible');
      expect(contPromptData.prompt).toContain('Arthur');
      expect(contPromptData.prompt).toContain('waterproof chart pointing toward Pier Nine');

      const contImportRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: continueTask,
          rawResponse: `\`\`\`json\n${JSON.stringify({
            chapterTitle: 'Chapter 2: Dockside Coordinates',
            paragraphs: [
              'Nora held the chart against her brass lamp and recognized the old lighthouse grid.',
              'Together they set out toward Pier Nine before the harbor bell rang twice.'
            ],
            updatedSummary:
              'Arthur and Nora decoded the lighthouse grid on the pendulum chart and headed to Pier Nine.',
            nextPlotHooks: ['进入废弃灯塔底层', '躲避码头巡逻人', '打开暗格铁盒']
          })}\n\`\`\``
        })
      });
      expect(contImportRes.status).toBe(201);
      const contImportData = (await contImportRes.json()) as StudioWebImportResponse;
      expect(contImportData.chapterIndex).toBe(1);
      expect(contImportData.book.totalChapters).toBe(2);
      expect(contImportData.book.storyBible?.storySummary).toContain('decoded the lighthouse grid');
      expect(harness.getOutboundFetchCount()).toBe(0);
    } finally {
      harness.cleanup();
    }
  });
});
