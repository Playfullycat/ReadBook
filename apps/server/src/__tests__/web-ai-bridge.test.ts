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

  it('repairs unescaped dialogue double quotes, trailing quotes, and trailing commas in Gemini web JSON replies', async () => {
    const harness = createZeroKeyTestHarness();

    try {
      const geminiRawNovelReply = `{
"title": "The Midnight Postcard",
"description": "三年前神秘失踪的祖父突然寄来一张盖着昨天邮戳的明信片，将海滨旧书店店员Clara卷入一场扑朔迷离的秘密追查。当信中警告的“银怀表男人”推开书店大门时，唯一能解开真相的14号黄铜钥匙正藏在她的口袋里。",
"setting": "Present-day Silverhaven, a foggy coastal town in England known for its old harbor, cliffside lighthouse, and quiet cobblestone streets（现代英国多雾海滨小镇银港，拥有古老码头、悬崖灯塔与安静的旧书店街区）。",
"characters": [
{
"name": "Clara Lin",
"role": "主角",
"traits": "细心冷静的月升旧书店店员，观察力敏锐，一直没有放弃寻找三年前离奇失踪的祖父Arthur。"
},
{
"name": "Leo Vance",
"role": "搭档",
"traits": "小镇邮局的年轻夜班分拣员，记忆力极佳且熟悉镇上每一条街巷，愿意帮Clara追查神秘明信片的来源。"
},
{
"name": "Victor Hale",
"role": "对手",
"traits": "随身携带银怀表的神秘古董收藏家，举止优雅却城府极深，正不惜代价寻找Clara祖父藏起来的某样东西。"
}
],
"outline": [
"Chapter 1: Clara receives a mysterious postcard in her missing grandfather's handwriting and finds a brass key behind a blue clock just as a man with a silver watch enters the shop.",
"Chapter 2: Clara hides the key, stays calm under Victor Hale's polite questions, and asks her postal worker friend Leo to trace the postcard's postmark."
],
"chapterTitle": "Chapter 1: Behind the Blue Clock",
"paragraphs": [
"Rain tapped against the front window of Moonrise Bookshop. Clara Lin stood behind the wooden counter with a cup of hot tea. Every Friday morning felt quiet on Harbor Street, and Clara liked it that way. Then the small door bell rang, and the postman dropped a stack of letters onto the desk.",
"Clara picked up the mail and froze. On top of the pile lay a picture postcard of the old white lighthouse. She turned it over with shaking hands. She knew that neat black handwriting right away. It belonged to her grandfather, Arthur—who vanished without a trace three years ago.",
"Her heart beat fast as she read the short message: "Clara, I am out of time. Do not trust the man with the silver watch. Look behind the blue clock." Clara took a deep breath and checked the postmark. It showed yesterday's date, right here in Silverhaven. How could a missing man send a postcard?",
"Across the room, an old blue wall clock ticked softly above the history shelf. Clara walked over, stood on a low stool, and lifted the clock off its hook. Taped to the back was a small envelope covered in dust. Inside it, her fingers touched cold metal—a tiny brass key with the number 14 cut into the handle.",
"Suddenly, the brass bell above the shop door rang again. "Excuse me," a low, polite voice said from the doorway.",
"Clara jumped and quickly slipped the key into her coat pocket. A tall man in a dark grey coat stood near the counter, folding a wet black umbrella. He smiled warmly, reached into his vest, and pulled out a shining silver watch to check the time. "Good morning," he said, stepping closer. "I believe your grandfather left something here for me.""
],
"storySummary": "On a rainy Friday morning at Moonrise Bookshop in Silverhaven, Clara Lin receives a postcard written in the handwriting of her grandfather Arthur, who disappeared three years ago.",
"nextPlotHooks": [
"保持镇定假装毫不知情，礼貌打发走男人后立刻去找邮局好友Leo查邮戳",
"不动声色地与男人周旋，故意提起祖父的名字来试探他的真实目的",
"借口去后屋查找旧账本，带着14号钥匙从书店后门悄悄溜向火车站",
]
}`;

      const novelImportRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: {
            kind: 'novel_create',
            params: {
              genre: 'mystery',
              targetChapters: 10,
              wordsPerChapter: 300,
              cefrLevel: 'A2',
              vocabSize: 1000,
              annotateChunks: false
            }
          },
          rawResponse: geminiRawNovelReply
        })
      });
      expect(novelImportRes.status).toBe(201);
      const created = (await novelImportRes.json()) as StudioWebImportResponse;
      expect(created.book.title).toBe('The Midnight Postcard');
      expect(created.book.storyBible?.characters).toHaveLength(3);
      expect(created.book.storyBible?.nextPlotHooks).toHaveLength(3);

      const chRes = await harness.app.request(`/api/books/${created.book.id}/chapters/0`);
      expect(chRes.status).toBe(200);
      const chBody = await chRes.json();
      expect(chBody.paragraphs).toHaveLength(6);
      const p5Text = chBody.paragraphs[4].sentences.map((s: { text: string }) => s.text).join(' ');
      const p6Text = chBody.paragraphs[5].sentences.map((s: { text: string }) => s.text).join(' ');
      expect(p5Text).toContain('"Excuse me,"');
      expect(p6Text).toContain('"Good morning,"');
      expect(p6Text).toContain('"I believe your grandfather left something here for me."');

      const chImportRes = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: created.book.id,
          chapterIndex: 0,
          mode: 'standard',
          rawResponse: `{"s":[{"id":"0","c":[["Rain tapped","雨滴敲打","主谓"],["against the front window of Moonrise Bookshop.","在月升书店的前窗上","状语"]],"p":[["front window","前窗","复合名词"]],"t":"雨滴敲打在"月升书店"的前窗上。",},]}`
        })
      });
      expect(chImportRes.status).toBe(200);
      const chImportData = (await chImportRes.json()) as ChapterWebImportResponse;
      expect(chImportData.importedCount).toBe(1);
      expect(harness.getOutboundFetchCount()).toBe(0);
    } finally {
      harness.cleanup();
    }
  });

  it('supports one-shot Studio web prompt & import with inline chunks, phrases, translations, and grammar across articles and serialized novels', async () => {
    const harness = createZeroKeyTestHarness();

    try {
      const articlePromptAnnotatedRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'article',
          params: {
            topic: 'A quiet morning at a harbor cafe',
            style: 'story',
            wordCount: 300,
            annotateChunks: true
          }
        })
      });
      expect(articlePromptAnnotatedRes.status).toBe(200);
      const articlePromptAnnotated =
        (await articlePromptAnnotatedRes.json()) as StudioWebPromptResponse;
      expect(articlePromptAnnotated.prompt).toContain('"c":');
      expect(articlePromptAnnotated.prompt).toContain('"p":');
      expect(articlePromptAnnotated.prompt).toContain('"t":');
      expect(articlePromptAnnotated.prompt).toContain('"g":');

      const articlePromptPlainRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'article',
          params: {
            topic: 'A quiet morning at a harbor cafe',
            style: 'story',
            wordCount: 300,
            annotateChunks: false
          }
        })
      });
      expect(articlePromptPlainRes.status).toBe(200);
      const articlePromptPlain = (await articlePromptPlainRes.json()) as StudioWebPromptResponse;
      expect(articlePromptPlain.prompt).toContain('"paragraphs": ["Paragraph 1..."');

      const oneShotArticleReply = `{
  "title": "Coffee by the Pier",
  "description": "海港咖啡馆的清晨短篇，附带一步到位意群、词组与语法拆解。",
  "paragraphs": [
    [
      {
        "text": "The harbor crew decided to set off before sunrise.",
        "c": [
          ["The harbor crew", "港口船员们", "主语"],
          ["decided to set off", "决定出发", "谓语"],
          ["before sunrise.", "在日出前", "状语"]
        ],
        "p": [
          ["harbor crew", "港口船员", "复合名词"],
          ["set off", "出发；动身", "动词短语"]
        ],
        "t": "港口船员们决定在日出前出发。",
        "g": {
          "sk": "crew decided to set off",
          "pts": ["decide to do sth 表示决定做某事", "set off 为不及物动词短语，意为出发"]
        }
      },
      {
        "c": [
          ["Maya poured", "玛雅倒了", "主谓"],
          ["a warm cup of coffee.", "一杯热咖啡", "宾语"]
        ],
        "p": [
          ["cup of coffee", "一杯咖啡", "固定搭配"]
        ],
        "t": "玛雅倒了一杯热咖啡。"
      }
    ],
    [
      {
        "text": "She smiled and said, "Take your time."",
        "c": [
          ["She smiled and said,", "她笑着说道", "主谓"],
          ["\\"Take your time.\\"", "慢慢来别急", "宾语"]
        ],
        "p": [
          ["Take your time", "慢慢来；别着急", "习语"]
        ],
        "t": "她笑着说："慢慢来，别着急。""
      }
    ]
  ]
}`;

      const artImportRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: {
            kind: 'article',
            params: {
              topic: 'A quiet morning at a harbor cafe',
              style: 'story',
              wordCount: 300,
              annotateChunks: true
            }
          },
          rawResponse: oneShotArticleReply
        })
      });
      expect(artImportRes.status).toBe(201);
      const artImported = (await artImportRes.json()) as StudioWebImportResponse;
      expect(artImported.book.preprocessStatus).toBe('done');
      expect(artImported.book.chapters[0].analysisStatus).toBe('done');
      expect(artImported.book.chapters[0].analysisLevel).toBe('deep');

      const ch0Res = await harness.app.request(`/api/books/${artImported.book.id}/chapters/0`);
      expect(ch0Res.status).toBe(200);
      const ch0 = await ch0Res.json();
      expect(ch0.paragraphs).toHaveLength(2);
      expect(ch0.paragraphs[0].sentences).toHaveLength(2);
      const firstSent = ch0.paragraphs[0].sentences[0];
      expect(firstSent.analyzedLevel).toBe('deep');
      expect(firstSent.aiChunks).toHaveLength(3);
      expect(firstSent.translation).toBe('港口船员们决定在日出前出发。');
      expect(firstSent.grammar?.skeleton).toBe('crew decided to set off');
      expect(ch0.paragraphs[0].sentences[1].text).toBe('Maya poured a warm cup of coffee.');
      expect(ch0.paragraphs[1].sentences[0].text).toContain('"Take your time."');

      const setIdx = firstSent.tokens.findIndex((t: string) => t.toLowerCase() === 'set');
      expect(setIdx).toBeGreaterThanOrEqual(0);
      const lookupRes = await harness.app.request('/api/analysis/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentenceId: firstSent.id,
          tokenIndex: setIdx
        })
      });
      expect(lookupRes.status).toBe(200);
      const lookup = (await lookupRes.json()) as PhraseLookupResponse;
      expect(lookup.source).toBe('preprocessed');
      expect(lookup.text.toLowerCase()).toBe('set off');
      expect(lookup.meaning).toBe('出发；动身');

      const novelCreateRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: {
            kind: 'novel_create',
            params: {
              genre: 'mystery',
              targetChapters: 4,
              wordsPerChapter: 300,
              annotateChunks: true
            }
          },
          rawResponse: JSON.stringify({
            title: 'Lantern Cove',
            description: '灯笼湾悬疑连载。',
            setting: 'Lantern Cove harbor',
            characters: [{ name: 'Eli', role: '主角', traits: '细心的灯塔学徒' }],
            outline: ['Chapter 1: Fog Signal', 'Chapter 2: Hidden Stairs'],
            chapterTitle: 'Chapter 1: Fog Signal',
            paragraphs: [
              [
                {
                  text: 'Eli turned on the brass lamp before the fog rolled in.',
                  c: [
                    ['Eli turned on', '伊莱打开了', '主谓'],
                    ['the brass lamp', '那盏黄铜灯', '宾语'],
                    ['before the fog rolled in.', '在浓雾涌来之前', '状语']
                  ],
                  p: [
                    ['turned on', '打开（开关/灯）', '动词短语'],
                    ['rolled in', '涌入；袭来', '动词短语']
                  ],
                  t: '在浓雾涌来之前，伊莱打开了那盏黄铜灯。'
                }
              ]
            ],
            storySummary: 'Eli lit the brass lamp as fog arrived at Lantern Cove.',
            nextPlotHooks: ['顺着雾笛声下楼梯查看']
          })
        })
      });
      expect(novelCreateRes.status).toBe(201);
      const createdNovel = (await novelCreateRes.json()) as StudioWebImportResponse;
      expect(createdNovel.book.preprocessStatus).toBe('done');
      expect(createdNovel.book.chapters[0].analysisStatus).toBe('done');

      const contPromptRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'novel_continue',
          bookId: createdNovel.book.id,
          params: {
            directionHint: '顺着雾笛声下楼梯查看',
            annotateChunks: true
          }
        })
      });
      expect(contPromptRes.status).toBe(200);
      const contPrompt = (await contPromptRes.json()) as StudioWebPromptResponse;
      expect(contPrompt.prompt).toContain('"c":');
      expect(contPrompt.prompt).toContain('Eli');

      const contImportRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: {
            kind: 'novel_continue',
            bookId: createdNovel.book.id,
            params: {
              directionHint: '顺着雾笛声下楼梯查看',
              annotateChunks: true
            }
          },
          rawResponse: JSON.stringify({
            chapterTitle: 'Chapter 2: Hidden Stairs',
            paragraphs: [
              [
                {
                  text: 'He climbed down the stone stairs without making a sound.',
                  c: [
                    ['He climbed down', '他顺着往下走', '主谓'],
                    ['the stone stairs', '石阶梯', '宾语'],
                    ['without making a sound.', '悄无声息地', '状语']
                  ],
                  p: [['climbed down', '爬下；走下', '动词短语']],
                  t: '他悄无声息地走下了石阶。'
                }
              ]
            ],
            updatedSummary: 'Eli lit the lamp and descended the stone stairs quietly.',
            nextPlotHooks: ['推开底层木门']
          })
        })
      });
      expect(contImportRes.status).toBe(201);
      const continuedNovel = (await contImportRes.json()) as StudioWebImportResponse;
      expect(continuedNovel.chapterIndex).toBe(1);
      expect(continuedNovel.book.preprocessStatus).toBe('done');
      expect(continuedNovel.book.chapters[1].analysisStatus).toBe('done');
      expect(harness.getOutboundFetchCount()).toBe(0);
    } finally {
      harness.cleanup();
    }
  });

  it('supports two-step Master Outline + Spaced-Repetition Vocab Syllabus + Chapter-by-Chapter Web AI workflow and slash-string chunk shorthand with zero outbound network calls', async () => {
    const harness = createZeroKeyTestHarness();

    try {
      const outlineTask = {
        kind: 'novel_outline' as const,
        params: {
          genre: 'mystery' as const,
          targetChapters: 6,
          wordsPerChapter: 500,
          cefrLevel: 'B1' as const,
          vocabSize: 4500,
          annotateChunks: true
        }
      };

      const outlinePromptRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(outlineTask)
      });
      expect(outlinePromptRes.status).toBe(200);
      const outlinePrompt = (await outlinePromptRes.json()) as StudioWebPromptResponse;
      expect(outlinePrompt.kind).toBe('novel_outline');
      expect(outlinePrompt.recommendedModelHint).toBeTruthy();
      expect(outlinePrompt.prompt).toContain('chapterPlans');
      expect(outlinePrompt.prompt).toContain('3-4');
      expect(outlinePrompt.prompt).toContain('vocabSyllabus');
      expect(outlinePrompt.prompt).toContain('introduceChapter');
      expect(outlinePrompt.prompt).toContain('recycleChapters');
      expect(outlinePrompt.prompt).toMatch(/do not write.*prose|not.*chapter prose/i);

      const ch1Events = [
        'Clara arrives at the mist-covered observatory at dusk.',
        'She discovers an encrypted brass dial hidden inside a broken telescope.',
        'A lantern flickers along the ridge as footsteps echo on the stone stairs.'
      ];
      const ch2Events = [
        'Clara brings the brass dial to watchmaker Owen before sunrise.',
        'Owen decodes the engraved coordinates pointing toward the dark forest.',
        'They notice someone has already torn the matching map from the archive.'
      ];

      const outlineImportRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: outlineTask,
          rawResponse: JSON.stringify({
            title: 'The Observatory Dial',
            description: '迷雾天文台与黄铜星盘暗语的六章悬疑分级连载。',
            setting: 'A foggy hillside observatory overlooking an old northern harbor',
            characters: [
              { name: 'Clara', role: '主角', traits: '细心果断的年轻天文档案员' },
              { name: 'Owen', role: '搭档', traits: '经验丰富的老钟表匠' },
              { name: 'Julian', role: '对手', traits: '神秘的古董星象仪器收藏家' }
            ],
            chapterPlans: [
              { chapter: 1, title: 'Chapter 1: Dusk at the Observatory', events: ch1Events },
              { chapter: 2, title: 'Chapter 2: The Watchmaker\'s Cipher', events: ch2Events },
              {
                chapter: 3,
                title: 'Chapter 3: Footprints in the Pine Ridge',
                events: [
                  'Clara and Owen follow the trail into the northern woods.',
                  'They uncover a locked iron box beneath an old boundary stone.',
                  'Julian confronts them in the fog.'
                ]
              },
              {
                chapter: 4,
                title: 'Chapter 4: The Missing Ledger',
                events: [
                  'Clara escapes with a wax rubbing of the seal.',
                  'Owen links the seal to an abandoned harbor guild.',
                  'A hidden witness sends an anonymous warning.'
                ]
              },
              {
                chapter: 5,
                title: 'Chapter 5: Midnight Tide',
                events: [
                  'They sneak into the old boathouse at low tide.',
                  'The brass dial unlocks a hidden mechanism behind the map wall.',
                  'Julian arrives with armed dock guards.'
                ]
              },
              {
                chapter: 6,
                title: 'Chapter 6: First Light',
                events: [
                  'Clara exposes the forged auction records to the harbor inspector.',
                  'Julian is detained before he can sail away.',
                  'The restored telescope reveals the founder\'s final message.'
                ]
              }
            ],
            vocabSyllabus: [
              { word: 'flicker', meaning: '闪烁；摇曳', introduceChapter: 1, recycleChapters: [2, 5] },
              { word: 'turn on', meaning: '打开（灯/开关）', introduceChapter: 1, recycleChapters: [2, 4] },
              { word: 'decipher', meaning: '破译；辨认', introduceChapter: 2, recycleChapters: [4, 6] },
              { word: 'trace back', meaning: '追溯回', introduceChapter: 2, recycleChapters: [3, 5] }
            ],
            nextPlotHooks: ['重点刻画天文台浓雾氛围', '强化脚步声逼近的悬念', '提前埋下星盘刻痕细节']
          })
        })
      });
      expect(outlineImportRes.status).toBe(201);
      const outlineImported = (await outlineImportRes.json()) as StudioWebImportResponse;
      expect(outlineImported.kind).toBe('novel_outline');
      expect(outlineImported.book.totalChapters).toBe(0);
      expect(outlineImported.book.chapters).toHaveLength(0);
      expect(outlineImported.book.storyBible?.characters).toHaveLength(3);
      expect(outlineImported.book.storyBible?.chapterPlans).toHaveLength(6);
      expect(outlineImported.book.storyBible?.vocabSyllabus).toEqual([
        { word: 'flicker', meaning: '闪烁；摇曳', introduceChapter: 1, recycleChapters: [2, 5] },
        { word: 'turn on', meaning: '打开（灯/开关）', introduceChapter: 1, recycleChapters: [2, 4] },
        { word: 'decipher', meaning: '破译；辨认', introduceChapter: 2, recycleChapters: [4, 6] },
        { word: 'trace back', meaning: '追溯回', introduceChapter: 2, recycleChapters: [3, 5] }
      ]);

      const bookGetRes = await harness.app.request(`/api/books/${outlineImported.book.id}`);
      expect(bookGetRes.status).toBe(200);
      const fetchedBook = await bookGetRes.json();
      expect(fetchedBook.totalChapters).toBe(0);
      expect(fetchedBook.chapters).toEqual([]);
      expect(fetchedBook.storyBible.chapterPlans).toHaveLength(6);

      const creationsRes = await harness.app.request('/api/studio/creations');
      expect(creationsRes.status).toBe(200);
      const creationsBody = await creationsRes.json();
      expect(
        creationsBody.creations.some(
          (b: { id: string; totalChapters: number }) =>
            b.id === outlineImported.book.id && b.totalChapters === 0
        )
      ).toBe(true);

      const ch1ContinueTask = {
        kind: 'novel_continue' as const,
        bookId: outlineImported.book.id,
        params: {
          directionHint: '',
          annotateChunks: true
        }
      };

      const ch1PromptRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ch1ContinueTask)
      });
      expect(ch1PromptRes.status).toBe(200);
      const ch1Prompt = (await ch1PromptRes.json()) as StudioWebPromptResponse;
      expect(ch1Prompt.nextChapterNumber).toBe(1);
      expect(ch1Prompt.chapterPlannedEvents).toEqual(ch1Events);
      expect(ch1Prompt.chapterNewVocab).toEqual(expect.arrayContaining(['flicker', 'turn on']));
      expect(ch1Prompt.chapterRecycleVocab).toEqual([]);
      for (const ev of ch1Events) {
        expect(ch1Prompt.prompt).toContain(ev);
      }
      expect(ch1Prompt.prompt).toContain('flicker');
      expect(ch1Prompt.prompt).toContain('turn on');
      expect(ch1Prompt.prompt).toContain('3-7');
      expect(ch1Prompt.prompt).toContain('in the dark forest');

      const ch1Summary =
        'Clara reached the foggy observatory at dusk and uncovered a hidden brass dial inside the broken telescope. When she began to turn on the desk lamp, a distant lantern started to flicker along the ridge. Hearing footsteps on the stone stairs, she slipped the dial into her coat pocket.';

      const ch1ImportRes = await harness.app.request('/api/studio/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: ch1ContinueTask,
          rawResponse: JSON.stringify({
            chapterTitle: 'Chapter 1: Dusk at the Observatory',
            paragraphs: [
              [
                {
                  text: 'Clara decided to turn on the desk lamp when the distant lantern began to flicker.',
                  c: [
                    ['Clara decided to turn on', '克拉拉决定打开', '主谓'],
                    ['the desk lamp', '台灯', '宾语'],
                    ['when the distant lantern began to flicker.', '当远处提灯开始闪烁时', '状语从句']
                  ],
                  p: [['turn on', '打开（开关/灯）', '动词短语']],
                  t: '当远处的提灯开始闪烁时，克拉拉决定打开台灯。',
                  g: {
                    sk: 'Clara decided to turn on the desk lamp',
                    pts: ['when 引导时间状语从句']
                  }
                }
              ]
            ],
            chapterSummary: ch1Summary,
            updatedSummary: ch1Summary,
            nextPlotHooks: ['天亮前带着黄铜星盘去找钟表匠 Owen']
          })
        })
      });
      expect(ch1ImportRes.status).toBe(201);
      const ch1Imported = (await ch1ImportRes.json()) as StudioWebImportResponse;
      expect(ch1Imported.chapterIndex).toBe(0);
      expect(ch1Imported.book.totalChapters).toBe(1);
      expect(ch1Imported.book.chapters[0].analysisStatus).toBe('done');
      expect(ch1Imported.book.storyBible?.lastChapterSummary).toBe(ch1Summary);
      expect(ch1Imported.usedReviewPhrases).toEqual(expect.arrayContaining(['flicker', 'turn on']));

      const ch2PromptRes = await harness.app.request('/api/studio/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'novel_continue',
          bookId: outlineImported.book.id,
          params: {
            directionHint: '',
            annotateChunks: true
          }
        })
      });
      expect(ch2PromptRes.status).toBe(200);
      const ch2Prompt = (await ch2PromptRes.json()) as StudioWebPromptResponse;
      expect(ch2Prompt.nextChapterNumber).toBe(2);
      expect(ch2Prompt.chapterPlannedEvents).toEqual(ch2Events);
      expect(ch2Prompt.chapterNewVocab).toEqual(expect.arrayContaining(['decipher', 'trace back']));
      expect(ch2Prompt.chapterRecycleVocab).toEqual(expect.arrayContaining(['flicker', 'turn on']));
      expect(ch2Prompt.prompt).toContain(ch1Summary);
      for (const ev of ch2Events) {
        expect(ch2Prompt.prompt).toContain(ev);
      }
      expect(ch2Prompt.prompt).toContain('decipher');
      expect(ch2Prompt.prompt).toContain('trace back');
      expect(ch2Prompt.prompt).toContain('flicker');
      expect(ch2Prompt.prompt).toContain('turn on');

      const slashBookRes = await harness.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Slash Chunk Shorthand Test',
          sourceType: 'paste',
          preprocessMode: 'none',
          content: 'In the dark forest he decided to turn on the lamp.'
        })
      });
      expect(slashBookRes.status).toBe(201);
      const { book: slashBook } = await slashBookRes.json();

      const analysisPromptRes = await harness.app.request('/api/analysis/web-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: slashBook.id,
          chapterIndex: 0,
          mode: 'standard'
        })
      });
      expect(analysisPromptRes.status).toBe(200);
      const analysisPromptData = (await analysisPromptRes.json()) as ChapterWebPromptResponse;
      expect(analysisPromptData.packets[0].prompt).toContain('3-7');
      expect(analysisPromptData.packets[0].prompt).toContain('in the dark forest');

      const slashImportRes = await harness.app.request('/api/analysis/web-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: slashBook.id,
          chapterIndex: 0,
          mode: 'standard',
          rawResponse: JSON.stringify({
            s: [
              {
                id: '0',
                c: 'In the dark forest / he decided to turn on the lamp.',
                p: [['turn on', '打开', '动词短语']],
                t: '在漆黑的森林里，他决定打开灯。'
              }
            ]
          })
        })
      });
      expect(slashImportRes.status).toBe(200);
      const slashImportData = (await slashImportRes.json()) as ChapterWebImportResponse;
      expect(slashImportData.importedCount).toBe(1);

      const slashChRes = await harness.app.request(`/api/books/${slashBook.id}/chapters/0`);
      expect(slashChRes.status).toBe(200);
      const slashCh = await slashChRes.json();
      const slashSent = slashCh.paragraphs[0].sentences[0];
      expect(slashSent.aiChunks).toHaveLength(2);
      expect(
        slashSent.tokens.slice(slashSent.aiChunks[0].start, slashSent.aiChunks[0].end + 1)
      ).toEqual(['In', 'the', 'dark', 'forest']);
      expect(
        slashSent.tokens.slice(slashSent.aiChunks[1].start, slashSent.aiChunks[1].end + 1)
      ).toEqual(['he', 'decided', 'to', 'turn', 'on', 'the', 'lamp', '.']);

      expect(harness.getOutboundFetchCount()).toBe(0);
    } finally {
      harness.cleanup();
    }
  });
});
