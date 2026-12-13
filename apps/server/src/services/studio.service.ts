import crypto from 'node:crypto';
import type {
  ArticleStyle,
  BookDetail,
  CefrLevel,
  ContinueNovelInput,
  CreateNovelInput,
  GenerateArticleInput,
  NovelGenre,
  StoryBible,
  StudioWebImportInput,
  StudioWebImportResponse,
  StudioWebPromptResponse,
  StudioWebTaskInput
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import type { SettingsService } from './settings.service.js';
import type { BookService } from './book.service.js';
import { AnalysisService, isAiReady } from './analysis.service.js';
import type { VocabService } from './vocab.service.js';
import { createChatCompletion } from '../lib/ai-client.js';
import {
  analyzeSentencesBatchWithAi,
  extractJsonObject
} from '../lib/chunk-analyzer.js';
import { buildChapterSentences, countWords } from '../lib/text-parser.js';

const STYLE_INSTRUCTIONS: Record<ArticleStyle, string> = {
  story: 'engaging short narrative story with vivid scenes and natural dialogue',
  editorial: 'thought-provoking magazine/newspaper feature essay (like The Economist / The Atlantic)',
  dialogue: 'natural, realistic modern conversational dialogue with brief narrative transitions',
  science: 'clear, fascinating popular science / psychology / tech explainer article'
};

const GENRE_LABELS: Record<NovelGenre, string> = {
  mystery: '悬疑推理 Mystery',
  scifi: '科幻冒险 Sci-Fi',
  workplace: '都市职场 Modern Workplace',
  fantasy: '奇幻成长 Fantasy',
  historical: '历史传奇 Historical Fiction',
  slice_of_life: '温暖治愈 Slice of Life'
};

function formatWebStudioPrompt(systemPrompt: string, userPrompt: string): string {
  return [
    systemPrompt,
    '',
    userPrompt,
    '',
    'IMPORTANT: Reply with ONE raw JSON object matching the schema above only (no extra prose outside JSON).'
  ].join('\n');
}

export class StudioService {
  private readonly continuingBooks = new Set<string>();

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly settingsService: SettingsService,
    private readonly bookService: BookService,
    private readonly analysisService: AnalysisService,
    private readonly vocabService: VocabService,
    private readonly fetchImpl?: typeof fetch
  ) {}

  private requireAi() {
    const ai = this.settingsService.getAiRuntimeConfig();
    if (!isAiReady(ai)) {
      throw new Error('尚未配置 AI 接口，请先前往「系统设置」配置 API Key 与模型');
    }
    return ai;
  }

  private pickTargetReviewPhrases(enabled: boolean, limit = 6): string[] {
    if (!enabled) return [];
    const due = this.vocabService.listItems({ dueOnly: true, limit }).items;
    if (due.length >= limit) {
      return due.map((v) => v.text);
    }
    const recent = this.vocabService.listItems({ limit }).items;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of [...due, ...recent]) {
      const key = item.text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item.text);
      if (out.length >= limit) break;
    }
    return out;
  }

  private async annotateChapterWithChunks(chapterId: string): Promise<void> {
    const ai = this.settingsService.getAiRuntimeConfig();
    if (!isAiReady(ai)) return;

    const rows = this.dbCtx.db
      .prepare(
        `SELECT id, text, tokens_json
         FROM sentences
         WHERE chapter_id = ?
         ORDER BY paragraph_index ASC, sentence_index ASC`
      )
      .all(chapterId) as Array<{ id: string; text: string; tokens_json: string }>;

    if (rows.length === 0) return;

    const sentences = rows.map((r) => ({
      id: r.id,
      text: r.text,
      tokens: JSON.parse(r.tokens_json) as string[]
    }));

    const batches: Array<typeof sentences> = [];
    for (let i = 0; i < sentences.length; i += 6) {
      batches.push(sentences.slice(i, i + 6));
    }

    const concurrency = Math.max(1, Math.min(4, ai.concurrency || 3));
    let cursor = 0;

    const worker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= batches.length) return;
        const batch = batches[idx];
        try {
          const resultMap = await analyzeSentencesBatchWithAi({
            sentences: batch,
            mode: 'standard',
            baseUrl: ai.baseUrl,
            apiKey: ai.apiKey,
            model: ai.fastModel,
            timeoutMs: ai.timeoutMs,
            fetchImpl: this.fetchImpl
          });
          for (const s of batch) {
            const analyzed = resultMap.get(s.id);
            if (analyzed) {
              this.analysisService.saveSentenceAnalysis(s.id, analyzed, 'standard');
            }
          }
        } catch {}
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, () => worker()));
    this.analysisService.recomputeChapterAndBookStatus(chapterId);
  }

  private insertChapterAndSentences(
    bookId: string,
    chapterIndex: number,
    chapterTitle: string,
    paragraphs: string[]
  ): { chapterId: string; wordCount: number } {
    const cleanParagraphs = paragraphs
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter((p) => p.length > 0);

    if (cleanParagraphs.length === 0) {
      throw new Error('AI 未生成有效正文段落，请重试');
    }

    const rawText = cleanParagraphs.join('\n\n');
    const wordCount = countWords(rawText);
    const chapterId = crypto.randomUUID();

    const db = this.dbCtx.db;
    db.prepare(
      `INSERT INTO chapters (
         id, book_id, chapter_index, title, raw_text, word_count,
         analysis_status, analysis_level, progress_paragraph, pre_reading_done
       ) VALUES (?, ?, ?, ?, ?, ?, 'none', 'none', 0, 0)`
    ).run(chapterId, bookId, chapterIndex, chapterTitle.trim(), rawText, wordCount);

    const parsedSentences = buildChapterSentences(cleanParagraphs);
    const insertSent = db.prepare(
      `INSERT INTO sentences (
         id, chapter_id, paragraph_index, sentence_index, text, tokens_json, analyzed_level
       ) VALUES (?, ?, ?, ?, ?, ?, 'none')`
    );

    for (const s of parsedSentences) {
      insertSent.run(
        crypto.randomUUID(),
        chapterId,
        s.paragraphIndex,
        s.sentenceIndex,
        s.text,
        JSON.stringify(s.tokens)
      );
    }

    return { chapterId, wordCount };
  }

  private prepareArticlePrompt(input: GenerateArticleInput) {
    const profile = this.settingsService.getVocabProfile();
    const cefrLevel: CefrLevel = input.cefrLevel ?? profile.cefrLevel;
    const vocabSize = input.vocabSize ?? profile.vocabSize;
    const unknownRatio = input.targetUnknownRatio ?? profile.targetUnknownRatio;
    const includeReview = input.includeReviewPhrases ?? profile.includeReviewPhrases;
    const targetPhrases = this.pickTargetReviewPhrases(includeReview, 6);

    const systemPrompt = `You are a master graded-reader English author specializing in Chunk Reading (comprehensible input i+1) for Chinese learners.
Write a compelling, natural English piece tailored strictly to:
- CEFR Level: ${cefrLevel} (approx. ${vocabSize} word vocabulary)
- Target unknown vocabulary ratio: ~${unknownRatio}% (keep ${Math.round(100 - unknownRatio)}% comfortable & fluid, introduce ~${unknownRatio}% rich natural collocations/expressions clear from context)
- Style: ${STYLE_INSTRUCTIONS[input.style]}
- Target length: approx. ${input.wordCount} English words across 4-8 well-paced paragraphs
- Naturally incorporate idiomatic multi-word phrases and collocations (e.g. phrasal verbs, compound nouns, prepositional phrases)${
      targetPhrases.length > 0
        ? `\n- REQUIRED: Naturally weave at least 3-5 of these learner review phrases into the text: ${targetPhrases.join(', ')}`
        : ''
    }

Return STRICT JSON ONLY:
{
  "title": "Engaging English Title",
  "description": "1-2句中文导读简介",
  "paragraphs": ["Paragraph 1...", "Paragraph 2...", "..."]
}`;

    return {
      cefrLevel,
      vocabSize,
      targetPhrases,
      systemPrompt,
      userPrompt: `Topic / Prompt: ${input.topic}`,
      titleHint: input.topic.slice(0, 80)
    };
  }

  private async persistArticleFromRaw(
    input: GenerateArticleInput,
    rawContent: string,
    prepared: ReturnType<StudioService['prepareArticlePrompt']>
  ): Promise<{
    book: BookDetail;
    usedReviewPhrases: string[];
  }> {
    const parsed = extractJsonObject<{
      title?: string;
      description?: string;
      paragraphs?: string[];
    }>(rawContent);

    const paragraphs = Array.isArray(parsed.paragraphs)
      ? parsed.paragraphs.map(String).filter((p) => p.trim().length > 0)
      : [];
    if (paragraphs.length === 0) {
      throw new Error('AI 未返回正文段落，请调整主题后重试');
    }

    const title = parsed.title?.trim() || prepared.titleHint;
    const description =
      parsed.description?.trim() ||
      `AI 依据 ${prepared.cefrLevel}（${prepared.vocabSize} 词）水平定制生成的英文专题文章。`;
    const levelTag = `${prepared.cefrLevel} · ${prepared.vocabSize}词`;
    const shouldAnnotate =
      Boolean(input.annotateChunks) && isAiReady(this.settingsService.getAiRuntimeConfig());

    const bookId = crypto.randomUUID();
    const db = this.dbCtx.db;
    let chapterId = '';

    db.exec('BEGIN');
    try {
      db.prepare(
        `INSERT INTO books (
           id, title, author, description, source_type, level_tag,
           preprocess_status, preprocess_mode, total_chapters, word_count, last_chapter_index
         ) VALUES (?, ?, 'AI Graded Author', ?, 'ai_article', ?, 'none', ?, 1, 0, 0)`
      ).run(bookId, title, description, levelTag, shouldAnnotate ? 'standard' : 'none');

      const inserted = this.insertChapterAndSentences(bookId, 0, title, paragraphs);
      chapterId = inserted.chapterId;

      db.prepare('UPDATE books SET word_count = ? WHERE id = ?').run(inserted.wordCount, bookId);
      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) {
        db.exec('ROLLBACK');
      }
      throw err;
    }

    if (shouldAnnotate && chapterId) {
      await this.annotateChapterWithChunks(chapterId);
    }

    const fullTextLower = paragraphs.join(' ').toLowerCase();
    const usedReviewPhrases = prepared.targetPhrases.filter((p) =>
      fullTextLower.includes(p.toLowerCase())
    );

    const book = this.bookService.getBookDetail(bookId)!;
    return { book, usedReviewPhrases };
  }

  async generateArticle(input: GenerateArticleInput): Promise<{
    book: BookDetail;
    usedReviewPhrases: string[];
  }> {
    const ai = this.requireAi();
    const prepared = this.prepareArticlePrompt(input);

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.strongModel,
      messages: [
        { role: 'system', content: prepared.systemPrompt },
        { role: 'user', content: prepared.userPrompt }
      ],
      temperature: 0.75,
      timeoutMs: Math.max(ai.timeoutMs, 60000),
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

    return this.persistArticleFromRaw(input, completion.content, prepared);
  }

  private prepareNovelCreatePrompt(input: CreateNovelInput) {
    const profile = this.settingsService.getVocabProfile();
    const cefrLevel: CefrLevel = input.cefrLevel ?? profile.cefrLevel;
    const vocabSize = input.vocabSize ?? profile.vocabSize;
    const unknownRatio = input.targetUnknownRatio ?? profile.targetUnknownRatio;
    const includeReview = input.includeReviewPhrases ?? profile.includeReviewPhrases;
    const targetPhrases = this.pickTargetReviewPhrases(includeReview, 6);
    const genreLabel = GENRE_LABELS[input.genre];

    const systemPrompt = `You are a bestselling graded-reader English novelist crafting a serialized novel for a Chinese learner practicing Chunk Reading.
Calibration:
- CEFR Level: ${cefrLevel} (approx. ${vocabSize} words, ~${unknownRatio}% fresh contextual expressions)
- Genre: ${genreLabel}
- Planned length: ${input.targetChapters} chapters, ~${input.wordsPerChapter} English words for Chapter 1
- Write vivid scenes, memorable dialogue, natural multi-word phrases/collocations, and end Chapter 1 with an engaging hook!${
      targetPhrases.length > 0
        ? `\n- Naturally weave in 2-4 of these review phrases: ${targetPhrases.join(', ')}`
        : ''
    }

Return STRICT JSON ONLY:
{
  "title": "Evocative English Novel Title",
  "description": "2句中文作品简介",
  "setting": "World & time setting (concise English/Chinese)",
  "characters": [
    { "name": "Name", "role": "主角/搭档/对手", "traits": "性格与动机简述" }
  ],
  "outline": ["Chapter 1 brief plot", "Chapter 2 brief plot", "..."],
  "chapterTitle": "Chapter 1: ...",
  "paragraphs": ["Paragraph 1...", "Paragraph 2...", "..."],
  "storySummary": "Concise summary of everything that happened in Chapter 1 for future chapter continuity",
  "nextPlotHooks": [
    "下章剧情走向选项1（简短中文）",
    "下章剧情走向选项2（简短中文）",
    "下章剧情走向选项3（简短中文）"
  ]
}`;

    const userPrompt = [
      input.title ? `Preferred title: ${input.title}` : 'Invent a memorable English title.',
      input.premise
        ? `User premise / idea: ${input.premise}`
        : `Invent a fresh, gripping ${genreLabel} premise with strong characters.`
    ].join('\n');

    return {
      cefrLevel,
      vocabSize,
      genreLabel,
      targetPhrases,
      systemPrompt,
      userPrompt,
      titleHint: input.title?.trim() || `${genreLabel} 连载小说`
    };
  }

  private async persistNovelCreateFromRaw(
    input: CreateNovelInput,
    rawContent: string,
    prepared: ReturnType<StudioService['prepareNovelCreatePrompt']>
  ): Promise<{
    book: BookDetail;
    usedReviewPhrases: string[];
  }> {
    const parsed = extractJsonObject<{
      title?: string;
      description?: string;
      setting?: string;
      characters?: Array<{ name?: string; role?: string; traits?: string }>;
      outline?: string[];
      chapterTitle?: string;
      paragraphs?: string[];
      storySummary?: string;
      nextPlotHooks?: string[];
    }>(rawContent);

    const paragraphs = Array.isArray(parsed.paragraphs)
      ? parsed.paragraphs.map(String).filter((p) => p.trim().length > 0)
      : [];
    if (paragraphs.length === 0) {
      throw new Error('AI 未返回小说第一章正文，请重试');
    }

    const title =
      parsed.title?.trim() || input.title?.trim() || `Untitled ${prepared.genreLabel} Novel`;
    const chapterTitle = parsed.chapterTitle?.trim() || 'Chapter 1';
    const description =
      parsed.description?.trim() ||
      `AI 依据 ${prepared.cefrLevel} 水平创作的 ${prepared.genreLabel} 连载小说。`;
    const levelTag = `${prepared.cefrLevel} · ${prepared.vocabSize}词`;

    const fullTextLower = paragraphs.join(' ').toLowerCase();
    const usedReviewPhrases = prepared.targetPhrases.filter((p) =>
      fullTextLower.includes(p.toLowerCase())
    );

    const storyBible: StoryBible = {
      genre: prepared.genreLabel,
      premise: input.premise || description,
      setting: parsed.setting?.trim() || '',
      cefrLevel: prepared.cefrLevel,
      vocabSize: prepared.vocabSize,
      targetChapters: input.targetChapters,
      wordsPerChapter: input.wordsPerChapter,
      characters: Array.isArray(parsed.characters)
        ? parsed.characters
            .filter((c) => c.name)
            .map((c) => ({
              name: String(c.name).trim(),
              role: String(c.role ?? '角色').trim(),
              traits: String(c.traits ?? '').trim()
            }))
        : [],
      outline: Array.isArray(parsed.outline)
        ? parsed.outline.map((o) => String(o).trim()).filter(Boolean)
        : [],
      storySummary: parsed.storySummary?.trim() || `Chapter 1 (${chapterTitle}) completed.`,
      nextPlotHooks:
        Array.isArray(parsed.nextPlotHooks) && parsed.nextPlotHooks.length > 0
          ? parsed.nextPlotHooks.map((h) => String(h).trim()).filter(Boolean).slice(0, 3)
          : ['顺着当前悬念深入调查', '引入一位关键新人物', '推进主角内心成长与转折'],
      targetPhrasesUsed: usedReviewPhrases
    };

    const shouldAnnotate =
      Boolean(input.annotateChunks) && isAiReady(this.settingsService.getAiRuntimeConfig());
    const bookId = crypto.randomUUID();
    const db = this.dbCtx.db;
    let chapterId = '';

    db.exec('BEGIN');
    try {
      db.prepare(
        `INSERT INTO books (
           id, title, author, description, source_type, level_tag, story_bible_json,
           preprocess_status, preprocess_mode, total_chapters, word_count, last_chapter_index
         ) VALUES (?, ?, 'AI Novel Studio', ?, 'ai_novel', ?, ?, 'none', ?, 1, 0, 0)`
      ).run(
        bookId,
        title,
        description,
        levelTag,
        JSON.stringify(storyBible),
        shouldAnnotate ? 'standard' : 'none'
      );

      const inserted = this.insertChapterAndSentences(bookId, 0, chapterTitle, paragraphs);
      chapterId = inserted.chapterId;

      db.prepare('UPDATE books SET word_count = ? WHERE id = ?').run(inserted.wordCount, bookId);
      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) {
        db.exec('ROLLBACK');
      }
      throw err;
    }

    if (shouldAnnotate && chapterId) {
      await this.annotateChapterWithChunks(chapterId);
    }

    return {
      book: this.bookService.getBookDetail(bookId)!,
      usedReviewPhrases
    };
  }

  async createNovel(input: CreateNovelInput): Promise<{
    book: BookDetail;
    usedReviewPhrases: string[];
  }> {
    const ai = this.requireAi();
    const prepared = this.prepareNovelCreatePrompt(input);

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.strongModel,
      messages: [
        { role: 'system', content: prepared.systemPrompt },
        { role: 'user', content: prepared.userPrompt }
      ],
      temperature: 0.82,
      timeoutMs: Math.max(ai.timeoutMs, 75000),
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

    return this.persistNovelCreateFromRaw(input, completion.content, prepared);
  }

  private prepareNovelContinuePrompt(bookId: string, input: ContinueNovelInput) {
    const existing = this.bookService.getBookDetail(bookId);
    if (!existing) {
      throw new Error('小说不存在');
    }
    if (existing.sourceType !== 'ai_novel' || !existing.storyBible) {
      throw new Error('该书籍不是 AI 连载小说，无法自动续写');
    }

    const bible = existing.storyBible;
    const profile = this.settingsService.getVocabProfile();
    const nextChapterIndex = existing.chapters.length;
    const nextChapterNumber = nextChapterIndex + 1;
    const wordsTarget = input.wordsPerChapter ?? bible.wordsPerChapter ?? 500;
    const includeReview = input.includeReviewPhrases ?? profile.includeReviewPhrases;
    const targetPhrases = this.pickTargetReviewPhrases(includeReview, 5);

    const prevChapter = this.dbCtx.db
      .prepare('SELECT title, raw_text FROM chapters WHERE book_id = ? ORDER BY chapter_index DESC LIMIT 1')
      .get(bookId) as { title: string; raw_text: string } | undefined;

    const prevEnding = prevChapter
      ? prevChapter.raw_text.split(/\n{2,}/).slice(-2).join('\n\n').slice(-1200)
      : '';

    const systemPrompt = `You are continuing the serialized graded-reader English novel "${existing.title}".
Maintain 100% continuity of characters, tone, and plot while strictly keeping English matched to:
- CEFR Level: ${bible.cefrLevel} (approx. ${bible.vocabSize} words)
- Target length: ~${wordsTarget} English words across 5-8 paragraphs
- Include natural, idiomatic English phrases & collocations suitable for Chunk Reading${
      targetPhrases.length > 0
        ? `\n- Naturally weave in 2-4 of these learner review phrases: ${targetPhrases.join(', ')}`
        : ''
    }

Return STRICT JSON ONLY:
{
  "chapterTitle": "Chapter ${nextChapterNumber}: ...",
  "paragraphs": ["Paragraph 1...", "Paragraph 2...", "..."],
  "updatedSummary": "Updated cumulative summary covering Chapters 1 through ${nextChapterNumber}",
  "nextPlotHooks": [
    "第${nextChapterNumber + 1}章可选剧情方向1（简短中文）",
    "第${nextChapterNumber + 1}章可选剧情方向2（简短中文）",
    "第${nextChapterNumber + 1}章可选剧情方向3（简短中文）"
  ]
}`;

    const userPrompt = [
      `Story Bible:`,
      `- Genre: ${bible.genre}`,
      `- Setting: ${bible.setting}`,
      `- Characters: ${bible.characters.map((c) => `${c.name} (${c.role}: ${c.traits})`).join('; ')}`,
      bible.outline.length > 0 ? `- Planned Outline: ${bible.outline.join(' | ')}` : '',
      `- Cumulative Story So Far: ${bible.storySummary}`,
      prevEnding ? `- Ending of previous chapter (${prevChapter?.title}):\n${prevEnding}` : '',
      input.directionHint?.trim()
        ? `- Reader's chosen direction for Chapter ${nextChapterNumber}: ${input.directionHint.trim()}`
        : `- Advance smoothly to Chapter ${nextChapterNumber} of ${bible.targetChapters}.`
    ]
      .filter(Boolean)
      .join('\n');

    return {
      existing,
      bible,
      nextChapterIndex,
      nextChapterNumber,
      targetPhrases,
      systemPrompt,
      userPrompt,
      titleHint: `${existing.title} · Chapter ${nextChapterNumber}`
    };
  }

  private async persistNovelContinueFromRaw(
    bookId: string,
    input: ContinueNovelInput,
    rawContent: string,
    prepared: ReturnType<StudioService['prepareNovelContinuePrompt']>
  ): Promise<{
    book: BookDetail;
    newChapterIndex: number;
    usedReviewPhrases: string[];
  }> {
    const parsed = extractJsonObject<{
      chapterTitle?: string;
      paragraphs?: string[];
      updatedSummary?: string;
      nextPlotHooks?: string[];
    }>(rawContent);

    const paragraphs = Array.isArray(parsed.paragraphs)
      ? parsed.paragraphs.map(String).filter((p) => p.trim().length > 0)
      : [];
    if (paragraphs.length === 0) {
      throw new Error('AI 未返回续写章节内容，请重试');
    }

    const { bible, nextChapterIndex, nextChapterNumber, targetPhrases } = prepared;
    const chapterTitle = parsed.chapterTitle?.trim() || `Chapter ${nextChapterNumber}`;
    const fullTextLower = paragraphs.join(' ').toLowerCase();
    const usedReviewPhrases = targetPhrases.filter((p) =>
      fullTextLower.includes(p.toLowerCase())
    );

    const nextBible: StoryBible = {
      ...bible,
      storySummary:
        parsed.updatedSummary?.trim() ||
        `${bible.storySummary}\nChapter ${nextChapterNumber} (${chapterTitle}) completed.`,
      nextPlotHooks:
        Array.isArray(parsed.nextPlotHooks) && parsed.nextPlotHooks.length > 0
          ? parsed.nextPlotHooks.map((h) => String(h).trim()).filter(Boolean).slice(0, 3)
          : bible.nextPlotHooks,
      targetPhrasesUsed: Array.from(new Set([...bible.targetPhrasesUsed, ...usedReviewPhrases]))
    };

    const db = this.dbCtx.db;
    let chapterId = '';
    let actualChapterIndex = nextChapterIndex;

    db.exec('BEGIN IMMEDIATE');
    try {
      const maxRow = db
        .prepare('SELECT COALESCE(MAX(chapter_index), -1) AS max_idx FROM chapters WHERE book_id = ?')
        .get(bookId) as { max_idx: number };
      actualChapterIndex = Number(maxRow.max_idx) + 1;

      const inserted = this.insertChapterAndSentences(
        bookId,
        actualChapterIndex,
        chapterTitle,
        paragraphs
      );
      chapterId = inserted.chapterId;

      db.prepare(
        `UPDATE books
         SET total_chapters = total_chapters + 1,
             word_count = word_count + ?,
             story_bible_json = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(inserted.wordCount, JSON.stringify(nextBible), bookId);

      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) {
        db.exec('ROLLBACK');
      }
      throw err;
    }

    const shouldAnnotate =
      Boolean(input.annotateChunks) && isAiReady(this.settingsService.getAiRuntimeConfig());
    if (shouldAnnotate && chapterId) {
      await this.annotateChapterWithChunks(chapterId);
    }

    return {
      book: this.bookService.getBookDetail(bookId)!,
      newChapterIndex: actualChapterIndex,
      usedReviewPhrases
    };
  }

  async continueNovelChapter(
    bookId: string,
    input: ContinueNovelInput
  ): Promise<{
    book: BookDetail;
    newChapterIndex: number;
    usedReviewPhrases: string[];
  }> {
    const ai = this.requireAi();
    if (this.continuingBooks.has(bookId)) {
      throw new Error('当前小说正在生成下一章，请等待完成后再试');
    }
    this.continuingBooks.add(bookId);

    try {
      const prepared = this.prepareNovelContinuePrompt(bookId, input);
      const completion = await createChatCompletion({
        baseUrl: ai.baseUrl,
        apiKey: ai.apiKey,
        model: ai.strongModel,
        messages: [
          { role: 'system', content: prepared.systemPrompt },
          { role: 'user', content: prepared.userPrompt }
        ],
        temperature: 0.8,
        timeoutMs: Math.max(ai.timeoutMs, 75000),
        responseFormatJson: true,
        fetchImpl: this.fetchImpl
      });

      return await this.persistNovelContinueFromRaw(bookId, input, completion.content, prepared);
    } finally {
      this.continuingBooks.delete(bookId);
    }
  }

  buildWebPrompt(task: StudioWebTaskInput): StudioWebPromptResponse {
    if (task.kind === 'article') {
      const prepared = this.prepareArticlePrompt(task.params);
      return {
        kind: 'article',
        titleHint: prepared.titleHint,
        prompt: formatWebStudioPrompt(prepared.systemPrompt, prepared.userPrompt),
        targetReviewPhrases: prepared.targetPhrases
      };
    }

    if (task.kind === 'novel_create') {
      const prepared = this.prepareNovelCreatePrompt(task.params);
      return {
        kind: 'novel_create',
        titleHint: prepared.titleHint,
        prompt: formatWebStudioPrompt(prepared.systemPrompt, prepared.userPrompt),
        targetReviewPhrases: prepared.targetPhrases
      };
    }

    const prepared = this.prepareNovelContinuePrompt(task.bookId, task.params);
    return {
      kind: 'novel_continue',
      titleHint: prepared.titleHint,
      prompt: formatWebStudioPrompt(prepared.systemPrompt, prepared.userPrompt),
      targetReviewPhrases: prepared.targetPhrases,
      nextChapterNumber: prepared.nextChapterNumber
    };
  }

  async importWebResponse(input: StudioWebImportInput): Promise<StudioWebImportResponse> {
    const { task, rawResponse } = input;

    if (task.kind === 'article') {
      const prepared = this.prepareArticlePrompt(task.params);
      const created = await this.persistArticleFromRaw(task.params, rawResponse, prepared);
      return {
        kind: 'article',
        book: created.book,
        chapterIndex: 0,
        usedReviewPhrases: created.usedReviewPhrases
      };
    }

    if (task.kind === 'novel_create') {
      const prepared = this.prepareNovelCreatePrompt(task.params);
      const created = await this.persistNovelCreateFromRaw(task.params, rawResponse, prepared);
      return {
        kind: 'novel_create',
        book: created.book,
        chapterIndex: 0,
        usedReviewPhrases: created.usedReviewPhrases
      };
    }

    if (this.continuingBooks.has(task.bookId)) {
      throw new Error('当前小说正在生成下一章，请等待完成后再试');
    }
    this.continuingBooks.add(task.bookId);

    try {
      const prepared = this.prepareNovelContinuePrompt(task.bookId, task.params);
      const created = await this.persistNovelContinueFromRaw(
        task.bookId,
        task.params,
        rawResponse,
        prepared
      );
      return {
        kind: 'novel_continue',
        book: created.book,
        chapterIndex: created.newChapterIndex,
        usedReviewPhrases: created.usedReviewPhrases
      };
    } finally {
      this.continuingBooks.delete(task.bookId);
    }
  }

  listCreations(): BookDetail[] {
    const rows = this.dbCtx.db
      .prepare(
        `SELECT id FROM books
         WHERE source_type IN ('ai_article', 'ai_novel')
         ORDER BY updated_at DESC, created_at DESC`
      )
      .all() as Array<{ id: string }>;

    const details: BookDetail[] = [];
    for (const r of rows) {
      const d = this.bookService.getBookDetail(r.id);
      if (d) details.push(d);
    }
    return details;
  }
}
