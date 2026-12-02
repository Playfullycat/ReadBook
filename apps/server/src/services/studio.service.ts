import crypto from 'node:crypto';
import type {
  ArticleStyle,
  BookDetail,
  CefrLevel,
  ContinueNovelInput,
  CreateNovelInput,
  GenerateArticleInput,
  NovelGenre,
  StoryBible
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

export class StudioService {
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
        } catch {
          // Non-fatal: keep generated article intact even if a single annotation batch fails
        }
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

  async generateArticle(input: GenerateArticleInput): Promise<{
    book: BookDetail;
    usedReviewPhrases: string[];
  }> {
    const ai = this.requireAi();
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

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.strongModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Topic / Prompt: ${input.topic}` }
      ],
      temperature: 0.75,
      timeoutMs: Math.max(ai.timeoutMs, 60000),
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

    const parsed = extractJsonObject<{
      title?: string;
      description?: string;
      paragraphs?: string[];
    }>(completion.content);

    const paragraphs = Array.isArray(parsed.paragraphs)
      ? parsed.paragraphs.map(String).filter((p) => p.trim().length > 0)
      : [];
    if (paragraphs.length === 0) {
      throw new Error('AI 未返回正文段落，请调整主题后重试');
    }

    const title = parsed.title?.trim() || input.topic.slice(0, 80);
    const description =
      parsed.description?.trim() || `AI 依据 ${cefrLevel}（${vocabSize} 词）水平定制生成的英文专题文章。`;
    const levelTag = `${cefrLevel} · ${vocabSize}词`;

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
      ).run(bookId, title, description, levelTag, input.annotateChunks ? 'standard' : 'none');

      const inserted = this.insertChapterAndSentences(bookId, 0, title, paragraphs);
      chapterId = inserted.chapterId;

      db.prepare('UPDATE books SET word_count = ? WHERE id = ?').run(inserted.wordCount, bookId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (input.annotateChunks && chapterId) {
      await this.annotateChapterWithChunks(chapterId);
    }

    const fullTextLower = paragraphs.join(' ').toLowerCase();
    const usedReviewPhrases = targetPhrases.filter((p) =>
      fullTextLower.includes(p.toLowerCase())
    );

    const book = this.bookService.getBookDetail(bookId)!;
    return { book, usedReviewPhrases };
  }

  async createNovel(input: CreateNovelInput): Promise<{
    book: BookDetail;
    usedReviewPhrases: string[];
  }> {
    const ai = this.requireAi();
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

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.strongModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.82,
      timeoutMs: Math.max(ai.timeoutMs, 75000),
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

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
    }>(completion.content);

    const paragraphs = Array.isArray(parsed.paragraphs)
      ? parsed.paragraphs.map(String).filter((p) => p.trim().length > 0)
      : [];
    if (paragraphs.length === 0) {
      throw new Error('AI 未返回小说第一章正文，请重试');
    }

    const title = parsed.title?.trim() || input.title?.trim() || `Untitled ${genreLabel} Novel`;
    const chapterTitle = parsed.chapterTitle?.trim() || 'Chapter 1';
    const description = parsed.description?.trim() || `AI 依据 ${cefrLevel} 水平创作的 ${genreLabel} 连载小说。`;
    const levelTag = `${cefrLevel} · ${vocabSize}词`;

    const fullTextLower = paragraphs.join(' ').toLowerCase();
    const usedReviewPhrases = targetPhrases.filter((p) =>
      fullTextLower.includes(p.toLowerCase())
    );

    const storyBible: StoryBible = {
      genre: genreLabel,
      premise: input.premise || description,
      setting: parsed.setting?.trim() || '',
      cefrLevel,
      vocabSize,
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
        input.annotateChunks ? 'standard' : 'none'
      );

      const inserted = this.insertChapterAndSentences(bookId, 0, chapterTitle, paragraphs);
      chapterId = inserted.chapterId;

      db.prepare('UPDATE books SET word_count = ? WHERE id = ?').run(inserted.wordCount, bookId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (input.annotateChunks && chapterId) {
      await this.annotateChapterWithChunks(chapterId);
    }

    return {
      book: this.bookService.getBookDetail(bookId)!,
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

    // Grab tail excerpt of previous chapter for seamless scene continuity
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

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.strongModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.8,
      timeoutMs: Math.max(ai.timeoutMs, 75000),
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

    const parsed = extractJsonObject<{
      chapterTitle?: string;
      paragraphs?: string[];
      updatedSummary?: string;
      nextPlotHooks?: string[];
    }>(completion.content);

    const paragraphs = Array.isArray(parsed.paragraphs)
      ? parsed.paragraphs.map(String).filter((p) => p.trim().length > 0)
      : [];
    if (paragraphs.length === 0) {
      throw new Error('AI 未返回续写章节内容，请重试');
    }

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

    db.exec('BEGIN');
    try {
      const inserted = this.insertChapterAndSentences(
        bookId,
        nextChapterIndex,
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
      db.exec('ROLLBACK');
      throw err;
    }

    if (input.annotateChunks && chapterId) {
      await this.annotateChapterWithChunks(chapterId);
    }

    return {
      book: this.bookService.getBookDetail(bookId)!,
      newChapterIndex: nextChapterIndex,
      usedReviewPhrases
    };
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
