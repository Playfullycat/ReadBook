import crypto from 'node:crypto';
import type {
  ArticleStyle,
  BookDetail,
  CefrLevel,
  ChapterGlossaryEntry,
  ContinueNovelInput,
  CreateNovelInput,
  GenerateArticleInput,
  NovelGenre,
  SentencePhrase,
  StoryBible,
  StoryChapterPlan,
  StoryVocabTarget,
  StudioWebImportInput,
  StudioWebImportResponse,
  StudioWebPromptResponse,
  StudioWebTaskInput
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import type { SettingsService } from './settings.service.js';
import type { BookService } from './book.service.js';
import { AnalysisService, isAiReady } from './analysis.service.js';
import type { PhraseLexiconService } from './phrase-lexicon.service.js';
import type { VocabService } from './vocab.service.js';
import type { TtsService } from './tts.service.js';
import type { PreprocessService } from './preprocess.service.js';
import { createChatCompletion } from '../lib/ai-client.js';
import {
  alignSingleSentenceAnalysis,
  analyzeSentencesBatchWithAi,
  CHAPTER_GLOSSARY_RULE,
  CHUNK_SPLITTING_RULE,
  extractJsonObject,
  extractTextFromRawSentence,
  inferAnalyzedMode,
  meetsAnalysisLevel,
  normalizeRawGlossary,
  type RawAiSentenceResult
} from '../lib/chunk-analyzer.js';
import {
  buildChapterSentences,
  countWords,
  splitSentences,
  tokenizeSentence
} from '../lib/text-parser.js';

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

const INLINE_PARAGRAPHS_SCHEMA = `[
    [
      {
        "text": "Exact English sentence 1.",
        "c": [["Exact English", "地道英文", "主语"], ["sentence 1.", "句子1", "宾语"]],
        "p": [["English sentence", "英文句子", "复合名词"]],
        "t": "自然中文译文。",
        "g": {
          "sk": "Core English clause skeleton（简述主干结构）",
          "pts": [
            "拆解要点1：引用英文片段说明从句/分词/介词短语如何修饰主干",
            "拆解要点2：说明时态/语态/地道句型或易错搭配亮点"
          ]
        }
      }
    ]
  ]`;

const INLINE_ANNOTATION_RULES = `
Inline Chunk Reading Preprocessing Rules (include complete preprocessing directly inside "paragraphs"):
- "paragraphs" MUST be an array of paragraphs, where EACH paragraph is an array of sentence objects in reading order.
- "text": Exact English sentence. Use curly quotes (“...”) or escaped quotes (\\") for dialogue inside strings.
- "c" (chunks): ${CHUNK_SPLITTING_RULE} Format: [exact_chunk_text, concise_zh_gloss(<=10字), brief_role(2-5字 like 主干/介词短语/定语从句/状语从句/不定式/分词短语/补语/插入语)].
- "p" (phrases): Extract ONLY genuinely useful 2-5 word collocations/phrasal verbs/idioms/compound nouns (max 4/sentence, NO single words, skip trivial combos like "in the"). Format: [exact_phrase_text, concise_zh_meaning(<=12字), type(复合名词/动词短语/介词短语/固定搭配/习语)]. Empty [] if none.
- "t": Natural fluent Chinese translation of the sentence.
- "g": {"sk":"Core English clause skeleton（简述主干结构）","pts":["拆解要点1（25-60字，引用英文片段讲清修饰/从句/分词关系）","拆解要点2（时态/语态/地道句型亮点）"]} — provide 2-3 concrete points for medium/complex sentences (1 point for brief dialogue; never repeat sk verbatim).
- "w" (chapter contextual glossary): ${CHAPTER_GLOSSARY_RULE}`;

const MODEL_HINTS = {
  article:
    '建议使用常规强模型（如 Gemini 2.5 Flash/Pro、Claude Sonnet、GPT-4o）一步生成正文与意群标注。',
  novel_outline:
    '建议使用强规划与长上下文模型（如 Gemini 2.5 Pro、Claude Sonnet、GPT-4o、DeepSeek-R1）一次性规划全书总大纲与间隔复习词表，暂不输出正文。',
  novel_create:
    '单步同时生成总大纲与第1章，建议使用长输出模型（如 Gemini 2.5 Pro、Claude Sonnet、GPT-4o）；长篇连载优先推荐两步法（先建总大纲，再逐章写作）。',
  novel_continue:
    '逐章写作并附带意群标注，建议使用强指令遵循模型（如 Gemini 2.5 Pro、Claude Sonnet、GPT-4o），每次仅输出当前单章以防截断。'
} as const;

export interface NovelVocabPlanBudget {
  perChapterNew: number;
  perChapterRecycle: number;
  totalCoreWords: number;
  perChapterTotalMin: number;
  perChapterTotalMax: number;
}

export function computeNovelVocabPlanBudget(
  targetChapters: number,
  wordsPerChapter: number
): NovelVocabPlanBudget {
  const perChapterNew = Math.max(5, Math.min(10, Math.round(wordsPerChapter / 65)));
  const perChapterRecycle = Math.max(3, Math.min(6, Math.round(perChapterNew * 0.6)));
  const totalCoreWords = Math.max(24, Math.min(120, Math.round(perChapterNew * targetChapters)));
  const perChapterTotalMin = perChapterNew + Math.max(2, perChapterRecycle - 1);
  const perChapterTotalMax = Math.min(18, perChapterNew + perChapterRecycle + 2);
  return {
    perChapterNew,
    perChapterRecycle,
    totalCoreWords,
    perChapterTotalMin,
    perChapterTotalMax
  };
}

export function normalizeChapterPlans(
  rawPlans: unknown,
  targetChapters?: number
): StoryChapterPlan[] {
  if (!Array.isArray(rawPlans)) return [];
  const maxChapter =
    typeof targetChapters === 'number' && Number.isFinite(targetChapters) && targetChapters >= 1
      ? Math.floor(targetChapters)
      : undefined;
  const byChapter = new Map<number, StoryChapterPlan>();

  rawPlans.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const obj = entry as {
      chapter?: unknown;
      title?: unknown;
      events?: unknown;
      summary?: unknown;
    };
    const parsedNum = Number(obj.chapter);
    const chapter =
      Number.isFinite(parsedNum) && parsedNum >= 1 ? Math.round(parsedNum) : idx + 1;
    if (maxChapter !== undefined && chapter > maxChapter) return;
    if (byChapter.has(chapter)) return;

    const title =
      typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : `Chapter ${chapter}`;
    let events: string[] = [];
    if (Array.isArray(obj.events)) {
      events = obj.events.map((e) => String(e).trim()).filter(Boolean);
    } else if (typeof obj.events === 'string' && obj.events.trim()) {
      events = [obj.events.trim()];
    } else if (typeof obj.summary === 'string' && obj.summary.trim()) {
      events = [obj.summary.trim()];
    }

    byChapter.set(chapter, { chapter, title, events });
  });

  return Array.from(byChapter.values()).sort((a, b) => a.chapter - b.chapter);
}

function deriveOutlineFromChapterPlans(plans: StoryChapterPlan[]): string[] {
  return plans.map((plan) => {
    const heading = /^chapter\s+\d+/i.test(plan.title)
      ? plan.title
      : `Chapter ${plan.chapter}: ${plan.title}`;
    return plan.events.length > 0 ? `${heading} — ${plan.events.join('; ')}` : heading;
  });
}

export function normalizeVocabSyllabus(
  rawSyllabus: unknown,
  targetChapters: number
): StoryVocabTarget[] {
  if (!Array.isArray(rawSyllabus)) return [];
  const maxChapter = Math.max(1, Math.floor(targetChapters || 1));
  const seen = new Set<string>();
  const result: StoryVocabTarget[] = [];

  for (const entry of rawSyllabus) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as {
      word?: unknown;
      meaning?: unknown;
      introduceChapter?: unknown;
      recycleChapters?: unknown;
    };
    const word = typeof obj.word === 'string' ? obj.word.replace(/\s+/g, ' ').trim() : '';
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const meaning = typeof obj.meaning === 'string' ? obj.meaning.trim() : '';
    const parsedIntro = Number(obj.introduceChapter);
    const introduceChapter = Number.isFinite(parsedIntro)
      ? Math.max(1, Math.min(maxChapter, Math.round(parsedIntro)))
      : 1;

    const recycleSet = new Set<number>();
    if (Array.isArray(obj.recycleChapters)) {
      for (const rawCh of obj.recycleChapters) {
        const ch = Number(rawCh);
        if (Number.isFinite(ch)) {
          const rounded = Math.round(ch);
          if (rounded > introduceChapter && rounded <= maxChapter) {
            recycleSet.add(rounded);
          }
        }
      }
    }

    result.push({
      word,
      meaning,
      introduceChapter,
      recycleChapters: Array.from(recycleSet).sort((a, b) => a - b)
    });
  }

  return result.sort((a, b) => a.introduceChapter - b.introduceChapter);
}

export function getChapterSyllabusSlice(
  bible: StoryBible,
  chapterNumber: number
): {
  chapterPlan: StoryChapterPlan | null;
  newVocab: StoryVocabTarget[];
  recycleVocab: StoryVocabTarget[];
} {
  const chapterPlan = bible.chapterPlans?.find((plan) => plan.chapter === chapterNumber) ?? null;
  const syllabus = bible.vocabSyllabus ?? [];
  const newVocab = syllabus.filter((item) => item.introduceChapter === chapterNumber);
  const recycleVocab = syllabus.filter(
    (item) =>
      item.introduceChapter !== chapterNumber && item.recycleChapters.includes(chapterNumber)
  );
  return { chapterPlan, newVocab, recycleVocab };
}

function collectUsedTrackingTerms(fullTextLower: string, termGroups: string[][]): string[] {
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const group of termGroups) {
    for (const term of group) {
      const clean = term.trim();
      const key = clean.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      candidates.push(clean);
    }
  }
  return candidates.filter((term) => fullTextLower.includes(term.toLowerCase()));
}

type ParsedStudioParagraph =
  | { kind: 'plain'; text: string }
  | {
      kind: 'annotated';
      sentences: Array<{
        text: string;
        raw: RawAiSentenceResult;
      }>;
    };

function hasNonEmptyValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return false;
}

function hasNonEmptyAnalysisFields(raw: RawAiSentenceResult): boolean {
  return (
    hasNonEmptyValue(raw.c) ||
    hasNonEmptyValue(raw.chunks) ||
    hasNonEmptyValue(raw.p) ||
    hasNonEmptyValue(raw.phrases) ||
    hasNonEmptyValue(raw.t) ||
    hasNonEmptyValue(raw.translation) ||
    hasNonEmptyValue(raw.g) ||
    hasNonEmptyValue(raw.grammar)
  );
}

function isRawAnnotatedSentenceEntry(value: unknown): value is RawAiSentenceResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return (
    'c' in value ||
    'chunks' in value ||
    'p' in value ||
    'phrases' in value ||
    't' in value ||
    'translation' in value ||
    'g' in value ||
    'grammar' in value ||
    'text' in value
  );
}

function extractAnnotatedSentencesList(entries: unknown[]): Array<{
  text: string;
  raw: RawAiSentenceResult;
}> {
  const result: Array<{ text: string; raw: RawAiSentenceResult }> = [];
  for (const item of entries) {
    if (typeof item === 'string') {
      const clean = item.replace(/\s+/g, ' ').trim();
      if (clean) {
        result.push({ text: clean, raw: { text: clean } });
      }
      continue;
    }
    if (!isRawAnnotatedSentenceEntry(item)) continue;
    const text = extractTextFromRawSentence(item);
    if (text) {
      result.push({ text, raw: item });
    }
  }
  return result;
}

function normalizeStudioParagraphs(
  rawParagraphs: unknown,
  rawAnnotatedParagraphs?: unknown
): ParsedStudioParagraph[] {
  const source = Array.isArray(rawAnnotatedParagraphs) ? rawAnnotatedParagraphs : rawParagraphs;
  if (!Array.isArray(source)) return [];

  const normalized: ParsedStudioParagraph[] = [];
  for (const entry of source) {
    if (typeof entry === 'string') {
      const clean = entry.replace(/\s+/g, ' ').trim();
      if (clean) {
        normalized.push({ kind: 'plain', text: clean });
      }
      continue;
    }
    if (Array.isArray(entry)) {
      const sentences = extractAnnotatedSentencesList(entry);
      if (sentences.length > 0) {
        normalized.push({ kind: 'annotated', sentences });
      }
      continue;
    }
    if (entry && typeof entry === 'object') {
      const obj = entry as { sentences?: unknown; text?: unknown };
      if (Array.isArray(obj.sentences)) {
        const sentences = extractAnnotatedSentencesList(obj.sentences);
        if (sentences.length > 0) {
          normalized.push({ kind: 'annotated', sentences });
        }
        continue;
      }
      if (isRawAnnotatedSentenceEntry(entry)) {
        const text = extractTextFromRawSentence(entry);
        if (text) {
          if (hasNonEmptyAnalysisFields(entry)) {
            normalized.push({ kind: 'annotated', sentences: [{ text, raw: entry }] });
          } else {
            normalized.push({ kind: 'plain', text });
          }
        }
      }
    }
  }

  return normalized;
}

function formatWebStudioPrompt(systemPrompt: string, userPrompt: string): string {
  return [
    systemPrompt,
    '',
    userPrompt,
    '',
    'IMPORTANT: Reply with ONE valid JSON object matching the schema above only (no extra prose outside JSON). For any dialogue or quotes inside JSON strings, use escaped quotes (\\") or curly quotes (“...”) so the JSON parses cleanly.'
  ].join('\n');
}

export class StudioService {
  private readonly continuingBooks = new Set<string>();
  private readonly phraseLexiconService: PhraseLexiconService;

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly settingsService: SettingsService,
    private readonly bookService: BookService,
    private readonly analysisService: AnalysisService,
    private readonly vocabService: VocabService,
    private readonly fetchImpl?: typeof fetch,
    phraseLexiconService?: PhraseLexiconService,
    private readonly ttsService?: TtsService,
    private readonly preprocessService?: PreprocessService
  ) {
    this.phraseLexiconService =
      phraseLexiconService ?? analysisService.getPhraseLexiconService();
  }

  private requireAi() {
    const ai = this.settingsService.getAiRuntimeConfig();
    if (!isAiReady(ai)) {
      throw new Error('尚未配置 AI 接口，请先前往「系统设置」配置 API Key 与模型');
    }
    return ai;
  }

  private collectBookExplainedTerms(bookId: string, maxItems = 40): string[] {
    const seen = new Set<string>();
    const terms: string[] = [];
    const addTerm = (raw: string | undefined) => {
      if (!raw) return;
      const clean = raw.replace(/\s+/g, ' ').trim();
      const key = clean.toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      terms.push(clean);
    };

    const glossaryRows = this.dbCtx.db
      .prepare(
        `SELECT glossary_json
         FROM chapters
         WHERE book_id = ? AND glossary_json IS NOT NULL
         ORDER BY chapter_index ASC`
      )
      .all(bookId) as Array<{ glossary_json: string }>;

    for (const row of glossaryRows) {
      try {
        const entries = JSON.parse(row.glossary_json) as ChapterGlossaryEntry[];
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          addTerm(entry.lemma || entry.word);
          if (terms.length >= maxItems) return terms;
        }
      } catch {}
    }

    const phraseRows = this.dbCtx.db
      .prepare(
        `SELECT s.phrases_json
         FROM sentences s
         INNER JOIN chapters c ON c.id = s.chapter_id
         WHERE c.book_id = ? AND s.phrases_json IS NOT NULL
         ORDER BY c.chapter_index ASC, s.paragraph_index ASC, s.sentence_index ASC`
      )
      .all(bookId) as Array<{ phrases_json: string }>;

    for (const row of phraseRows) {
      try {
        const phrases = JSON.parse(row.phrases_json) as SentencePhrase[];
        if (!Array.isArray(phrases)) continue;
        for (const p of phrases) {
          addTerm(p.lemma || p.text);
          if (terms.length >= maxItems) return terms;
        }
      } catch {}
    }

    return terms;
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
    for (let i = 0; i < sentences.length; i += 3) {
      batches.push(sentences.slice(i, i + 3));
    }

    const concurrency = Math.max(1, Math.min(4, ai.concurrency || 3));
    let cursor = 0;

    const worker = async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= batches.length) return;
        const batch = batches[idx];
        try {
          const skipKnownPhrases =
            this.phraseLexiconService.findKnownPhrasesForSentences(batch);
          const resultMap = await analyzeSentencesBatchWithAi({
            sentences: batch,
            mode: 'standard',
            baseUrl: ai.baseUrl,
            apiKey: ai.apiKey,
            model: ai.fastModel,
            reasoningEffort: ai.fastReasoningEffort,
            timeoutMs: ai.timeoutMs,
            fetchImpl: this.fetchImpl,
            skipKnownPhrases,
            extraSupplementMatcher: (tokens) =>
              this.phraseLexiconService.detectLexiconPhrasesInTokens(tokens)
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

  private async scheduleChapterAnnotation(
    bookId: string,
    chapterId: string,
    chapterIndex: number
  ): Promise<boolean> {
    if (this.preprocessService) {
      try {
        this.preprocessService.enqueueJob({
          bookId,
          mode: 'standard',
          scope: 'chapters',
          firstN: 1,
          chapterIndices: [chapterIndex]
        });
        return true;
      } catch {
        return false;
      }
    }
    await this.annotateChapterWithChunks(chapterId);
    return false;
  }

  private insertChapterAndSentences(
    bookId: string,
    chapterIndex: number,
    chapterTitle: string,
    paragraphs: ParsedStudioParagraph[],
    glossary?: ChapterGlossaryEntry[]
  ): {
    chapterId: string;
    wordCount: number;
    fullText: string;
    hasInlineAnnotations: boolean;
    maxAnalyzedLevel: 'none' | 'light' | 'standard' | 'deep';
  } {
    const paragraphTexts = paragraphs
      .map((p) =>
        p.kind === 'plain'
          ? p.text.replace(/\s+/g, ' ').trim()
          : p.sentences
              .map((s) => s.text.replace(/\s+/g, ' ').trim())
              .filter(Boolean)
              .join(' ')
      )
      .filter((p) => p.length > 0);

    if (paragraphTexts.length === 0) {
      throw new Error('AI 未生成有效正文段落，请重试');
    }

    const rawText = paragraphTexts.join('\n\n');
    const wordCount = countWords(rawText);
    const chapterId = crypto.randomUUID();
    const glossaryJson = glossary && glossary.length > 0 ? JSON.stringify(glossary) : null;

    const db = this.dbCtx.db;
    db.prepare(
      `INSERT INTO chapters (
         id, book_id, chapter_index, title, raw_text, word_count,
         analysis_status, analysis_level, progress_paragraph, pre_reading_done, glossary_json
       ) VALUES (?, ?, ?, ?, ?, ?, 'none', 'none', 0, 0, ?)`
    ).run(chapterId, bookId, chapterIndex, chapterTitle.trim(), rawText, wordCount, glossaryJson);

    const insertPlainSent = db.prepare(
      `INSERT INTO sentences (
         id, chapter_id, paragraph_index, sentence_index, text, tokens_json, analyzed_level
       ) VALUES (?, ?, ?, ?, ?, ?, 'none')`
    );
    const insertAnnotatedSent = db.prepare(
      `INSERT INTO sentences (
         id, chapter_id, paragraph_index, sentence_index, text, tokens_json,
         ai_chunks_json, phrases_json, translation, grammar_json, analyzed_level
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let hasInlineAnnotations = false;
    let maxAnalyzedLevel: 'none' | 'light' | 'standard' | 'deep' = 'none';
    let paragraphCursor = 0;
    const extraSupplementMatcher = (tokens: string[]) =>
      this.phraseLexiconService.detectLexiconPhrasesInTokens(tokens);
    const harvestedPhrases: SentencePhrase[] = [];

    for (const para of paragraphs) {
      if (para.kind === 'plain') {
        const clean = para.text.replace(/\s+/g, ' ').trim();
        if (!clean) continue;
        const parsed = buildChapterSentences([clean]);
        for (const s of parsed) {
          insertPlainSent.run(
            crypto.randomUUID(),
            chapterId,
            paragraphCursor,
            s.sentenceIndex,
            s.text,
            JSON.stringify(s.tokens)
          );
        }
        paragraphCursor += 1;
        continue;
      }

      let sentenceCursor = 0;
      for (const item of para.sentences) {
        const cleanText = item.text.replace(/\s+/g, ' ').trim();
        if (!cleanText) continue;
        if (!hasNonEmptyAnalysisFields(item.raw)) {
          for (const part of splitSentences(cleanText)) {
            const tokens = tokenizeSentence(part);
            if (tokens.length === 0) continue;
            insertPlainSent.run(
              crypto.randomUUID(),
              chapterId,
              paragraphCursor,
              sentenceCursor,
              part,
              JSON.stringify(tokens)
            );
            sentenceCursor += 1;
          }
          continue;
        }

        const tokens = tokenizeSentence(cleanText);
        if (tokens.length === 0) continue;
        const sentenceId = crypto.randomUUID();
        const aligned = alignSingleSentenceAnalysis(
          { id: sentenceId, text: cleanText, tokens },
          item.raw,
          extraSupplementMatcher
        );
        if (aligned.aiPhrases && aligned.aiPhrases.length > 0) {
          harvestedPhrases.push(...aligned.aiPhrases);
        }
        const level = inferAnalyzedMode(aligned);
        if (!meetsAnalysisLevel(maxAnalyzedLevel, level)) {
          maxAnalyzedLevel = level;
        }
        hasInlineAnnotations = true;

        insertAnnotatedSent.run(
          sentenceId,
          chapterId,
          paragraphCursor,
          sentenceCursor,
          cleanText,
          JSON.stringify(tokens),
          JSON.stringify(aligned.chunks),
          JSON.stringify(aligned.phrases),
          aligned.translation,
          aligned.grammar ? JSON.stringify(aligned.grammar) : null,
          level
        );
        sentenceCursor += 1;
      }
      if (sentenceCursor > 0) {
        paragraphCursor += 1;
      }
    }

    if (harvestedPhrases.length > 0) {
      this.phraseLexiconService.harvestPhrases(harvestedPhrases, 'studio');
    }

    this.analysisService.recomputeChapterAndBookStatus(chapterId);

    return {
      chapterId,
      wordCount,
      fullText: rawText,
      hasInlineAnnotations,
      maxAnalyzedLevel
    };
  }

  private prepareArticlePrompt(input: GenerateArticleInput, inlineAnnotations = false) {
    const profile = this.settingsService.getVocabProfile();
    const cefrLevel: CefrLevel = input.cefrLevel ?? profile.cefrLevel;
    const vocabSize = input.vocabSize ?? profile.vocabSize;
    const unknownRatio = input.targetUnknownRatio ?? profile.targetUnknownRatio;
    const includeReview = input.includeReviewPhrases ?? profile.includeReviewPhrases;
    const targetPhrases = this.pickTargetReviewPhrases(includeReview, 6);

    const paragraphsSchema = inlineAnnotations
      ? INLINE_PARAGRAPHS_SCHEMA
      : '["Paragraph 1...", "Paragraph 2...", "..."]';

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
    }${inlineAnnotations ? INLINE_ANNOTATION_RULES : ''}

Return STRICT JSON ONLY:
{
  "title": "Engaging English Title",
  "description": "1-2句中文导读简介",
  "paragraphs": ${paragraphsSchema}${
    inlineAnnotations
      ? ',\n  "w": [["watch", "n.", "怀表；手表", "此处指银怀表而非动词观看"]]'
      : ''
  }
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
    ttsPrefetchStarted: boolean;
    annotationQueued: boolean;
  }> {
    const parsed = extractJsonObject<{
      title?: string;
      description?: string;
      paragraphs?: unknown;
      annotatedParagraphs?: unknown;
      w?: unknown;
      glossary?: unknown;
    }>(rawContent);

    const paragraphs = normalizeStudioParagraphs(parsed.paragraphs, parsed.annotatedParagraphs);
    if (paragraphs.length === 0) {
      throw new Error('AI 未返回正文段落，请调整主题后重试');
    }
    const glossary = normalizeRawGlossary(parsed.w ?? parsed.glossary);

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
    let hasInlineAnnotations = false;
    let fullText = '';

    db.exec('BEGIN');
    try {
      db.prepare(
        `INSERT INTO books (
           id, title, author, description, source_type, level_tag,
           preprocess_status, preprocess_mode, total_chapters, word_count, last_chapter_index
         ) VALUES (?, ?, 'AI Graded Author', ?, 'ai_article', ?, 'none', ?, 1, 0, 0)`
      ).run(bookId, title, description, levelTag, shouldAnnotate ? 'standard' : 'none');

      const inserted = this.insertChapterAndSentences(bookId, 0, title, paragraphs, glossary);
      chapterId = inserted.chapterId;
      hasInlineAnnotations = inserted.hasInlineAnnotations;
      fullText = inserted.fullText;

      db.prepare(
        `UPDATE books
         SET word_count = ?,
             preprocess_mode = CASE WHEN ? != 'none' THEN ? ELSE preprocess_mode END
         WHERE id = ?`
      ).run(inserted.wordCount, inserted.maxAnalyzedLevel, inserted.maxAnalyzedLevel, bookId);
      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) {
        db.exec('ROLLBACK');
      }
      throw err;
    }

    let annotationQueued = false;
    if (shouldAnnotate && !hasInlineAnnotations && chapterId) {
      annotationQueued = await this.scheduleChapterAnnotation(bookId, chapterId, 0);
    }

    const ttsPrefetchStarted =
      this.ttsService?.triggerAutoPrefetchIfEnabled(bookId, 0, {
        reason: 'ai_write',
        override: input.autoPrefetchTts
      }) ?? false;

    const fullTextLower = fullText.toLowerCase();
    const usedReviewPhrases = prepared.targetPhrases.filter((p) =>
      fullTextLower.includes(p.toLowerCase())
    );

    const book = this.bookService.getBookDetail(bookId)!;
    return { book, usedReviewPhrases, ttsPrefetchStarted, annotationQueued };
  }

  async generateArticle(input: GenerateArticleInput): Promise<{
    book: BookDetail;
    usedReviewPhrases: string[];
    ttsPrefetchStarted: boolean;
    annotationQueued: boolean;
  }> {
    const ai = this.requireAi();
    const prepared = this.prepareArticlePrompt(input);

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.strongModel,
      reasoningEffort: ai.strongReasoningEffort,
      messages: [
        { role: 'system', content: prepared.systemPrompt },
        { role: 'user', content: prepared.userPrompt }
      ],
      temperature: 0.75,
      stream: true,
      timeoutMs: Math.max(ai.timeoutMs, 120000),
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

    return this.persistArticleFromRaw(input, completion.content, prepared);
  }

  private prepareNovelOutlinePrompt(input: CreateNovelInput) {
    const profile = this.settingsService.getVocabProfile();
    const cefrLevel: CefrLevel = input.cefrLevel ?? profile.cefrLevel;
    const vocabSize = input.vocabSize ?? profile.vocabSize;
    const unknownRatio = input.targetUnknownRatio ?? profile.targetUnknownRatio;
    const includeReview = input.includeReviewPhrases ?? profile.includeReviewPhrases;
    const targetPhrases = this.pickTargetReviewPhrases(includeReview, 8);
    const genreLabel = GENRE_LABELS[input.genre];
    const budget = computeNovelVocabPlanBudget(input.targetChapters, input.wordsPerChapter);

    const systemPrompt = `You are a master graded-reader English novel architect and curriculum designer for Chinese learners practicing Chunk Reading (i+1 comprehensible input).
Your job is Step 1 ONLY: design the complete Master Outline + Full-Book Spaced-Repetition Vocabulary Syllabus.
CRITICAL: DO NOT write any chapter prose, dialogue, or story paragraphs yet! Output ONLY the structured planning JSON so each chapter can be written cleanly one by one without truncation.

Calibration:
- CEFR Level: ${cefrLevel} (approx. ${vocabSize} word vocabulary, ~${unknownRatio}% fresh contextual expressions)
- Genre: ${genreLabel}
- Planned structure: ${input.targetChapters} chapters, approx. ${input.wordsPerChapter} English words per chapter (written later in Step 2)
- Master Outline ("chapterPlans"): Output EXACTLY ${input.targetChapters} chapter plans (chapter 1..${input.targetChapters}). Each chapter MUST have a vivid English title and 3-4 concrete, actionable plot events ("events") forming a cohesive narrative arc.
- Spaced-Repetition Vocabulary Syllabus ("vocabSyllabus"):
  * Design approx. ${budget.totalCoreWords} high-value target words or natural multi-word collocations/phrasal verbs across the full book.
  * Target pacing: introduce ~${budget.perChapterNew} new items per chapter and recycle ~${budget.perChapterRecycle} earlier items per chapter from Chapter 2 onward (${budget.perChapterTotalMin}-${budget.perChapterTotalMax} active syllabus targets per chapter).
  * Every entry MUST include "word", concise Chinese "meaning" (<=14字), "introduceChapter" (integer 1..${input.targetChapters}), and "recycleChapters" (array of 1-3 later chapter integers > introduceChapter for spaced repetition; final-chapter items may use []).${
      targetPhrases.length > 0
        ? `\n  * Incorporate relevant learner review phrases into vocabSyllabus where natural: ${targetPhrases.join(', ')}`
        : ''
    }

Return STRICT JSON ONLY:
{
  "title": "Evocative English Novel Title",
  "description": "2句中文作品导读简介",
  "setting": "World, era, and atmosphere (concise English/Chinese)",
  "characters": [
    { "name": "Name", "role": "主角/搭档/对手", "traits": "性格与动机简述" }
  ],
  "chapterPlans": [
    {
      "chapter": 1,
      "title": "Chapter 1: ...",
      "events": [
        "Concrete plot event 1",
        "Concrete plot event 2",
        "Concrete plot event 3"
      ]
    }
  ],
  "vocabSyllabus": [
    {
      "word": "target word or collocation",
      "meaning": "简明中文释义",
      "introduceChapter": 1,
      "recycleChapters": [2, 4]
    }
  ],
  "nextPlotHooks": [
    "第1章开篇可选切入方向1（简短中文）",
    "第1章开篇可选切入方向2（简短中文）",
    "第1章开篇可选切入方向3（简短中文）"
  ]
}`;

    const userPrompt = [
      input.title ? `Preferred title: ${input.title}` : 'Invent a memorable English title.',
      input.premise
        ? `User premise / idea: ${input.premise}`
        : `Invent a fresh, gripping ${genreLabel} premise with strong characters.`,
      `Plan all ${input.targetChapters} chapters (3-4 events each) and ~${budget.totalCoreWords} spaced-repetition vocabSyllabus targets now. Do NOT write chapter prose yet.`
    ].join('\n');

    return {
      cefrLevel,
      vocabSize,
      genreLabel,
      budget,
      targetPhrases,
      systemPrompt,
      userPrompt,
      titleHint: input.title?.trim() || `${genreLabel} 全书总大纲`
    };
  }

  private persistNovelOutlineFromRaw(
    input: CreateNovelInput,
    rawContent: string,
    prepared: ReturnType<StudioService['prepareNovelOutlinePrompt']>
  ): {
    book: BookDetail;
    usedReviewPhrases: string[];
  } {
    const parsed = extractJsonObject<{
      title?: string;
      description?: string;
      setting?: string;
      characters?: Array<{ name?: string; role?: string; traits?: string }>;
      outline?: string[];
      chapterPlans?: unknown;
      vocabSyllabus?: unknown;
      nextPlotHooks?: string[];
    }>(rawContent);

    let chapterPlans = normalizeChapterPlans(parsed.chapterPlans, input.targetChapters);
    const rawOutlineStrings = Array.isArray(parsed.outline)
      ? parsed.outline.map((o) => String(o).trim()).filter(Boolean)
      : [];
    if (chapterPlans.length === 0 && rawOutlineStrings.length > 0) {
      chapterPlans = rawOutlineStrings.slice(0, input.targetChapters).map((line, idx) => ({
        chapter: idx + 1,
        title: `Chapter ${idx + 1}`,
        events: [line]
      }));
    }
    if (chapterPlans.length === 0) {
      throw new Error('AI 未返回有效的章节大纲（chapterPlans），请重试');
    }

    const vocabSyllabus = normalizeVocabSyllabus(parsed.vocabSyllabus, input.targetChapters);
    const outline =
      rawOutlineStrings.length > 0
        ? rawOutlineStrings
        : deriveOutlineFromChapterPlans(chapterPlans);

    const title =
      parsed.title?.trim() || input.title?.trim() || `Untitled ${prepared.genreLabel} Novel`;
    const description =
      parsed.description?.trim() ||
      `AI 依据 ${prepared.cefrLevel} 水平规划的 ${prepared.genreLabel} 连载小说总大纲（共 ${input.targetChapters} 章）。`;
    const levelTag = `${prepared.cefrLevel} · ${prepared.vocabSize}词`;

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
            .filter((c) => c && typeof c === 'object' && c.name)
            .map((c) => ({
              name: String(c.name).trim(),
              role: String(c.role ?? '角色').trim(),
              traits: String(c.traits ?? '').trim()
            }))
        : [],
      outline,
      chapterPlans,
      vocabSyllabus,
      storySummary: '',
      lastChapterSummary: '',
      nextPlotHooks:
        Array.isArray(parsed.nextPlotHooks) && parsed.nextPlotHooks.length > 0
          ? parsed.nextPlotHooks.map((h) => String(h).trim()).filter(Boolean).slice(0, 3)
          : ['按第1章总大纲稳步展开开篇', '强化首章悬念与人物出场张力', '增加自然对话与高频搭配'],
      targetPhrasesUsed: []
    };

    const bookId = crypto.randomUUID();
    const db = this.dbCtx.db;
    db.prepare(
      `INSERT INTO books (
         id, title, author, description, source_type, level_tag, story_bible_json,
         preprocess_status, preprocess_mode, total_chapters, word_count, last_chapter_index
       ) VALUES (?, ?, 'AI Novel Studio', ?, 'ai_novel', ?, ?, 'none', 'none', 0, 0, 0)`
    ).run(bookId, title, description, levelTag, JSON.stringify(storyBible));

    return {
      book: this.bookService.getBookDetail(bookId)!,
      usedReviewPhrases: []
    };
  }

  async createNovelOutline(input: CreateNovelInput): Promise<{
    book: BookDetail;
    usedReviewPhrases: string[];
  }> {
    const ai = this.requireAi();
    const prepared = this.prepareNovelOutlinePrompt(input);

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.strongModel,
      reasoningEffort: ai.strongReasoningEffort,
      messages: [
        { role: 'system', content: prepared.systemPrompt },
        { role: 'user', content: prepared.userPrompt }
      ],
      temperature: 0.75,
      stream: true,
      timeoutMs: Math.max(ai.timeoutMs, 120000),
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

    return this.persistNovelOutlineFromRaw(input, completion.content, prepared);
  }

  private prepareNovelCreatePrompt(input: CreateNovelInput, inlineAnnotations = false) {
    const profile = this.settingsService.getVocabProfile();
    const cefrLevel: CefrLevel = input.cefrLevel ?? profile.cefrLevel;
    const vocabSize = input.vocabSize ?? profile.vocabSize;
    const unknownRatio = input.targetUnknownRatio ?? profile.targetUnknownRatio;
    const includeReview = input.includeReviewPhrases ?? profile.includeReviewPhrases;
    const targetPhrases = this.pickTargetReviewPhrases(includeReview, 6);
    const genreLabel = GENRE_LABELS[input.genre];
    const budget = computeNovelVocabPlanBudget(input.targetChapters, input.wordsPerChapter);
    const paragraphsSchema = inlineAnnotations
      ? INLINE_PARAGRAPHS_SCHEMA
      : '["Paragraph 1...", "Paragraph 2...", "..."]';

    const systemPrompt = `You are a bestselling graded-reader English novelist crafting a serialized novel for a Chinese learner practicing Chunk Reading.
Calibration:
- CEFR Level: ${cefrLevel} (approx. ${vocabSize} words, ~${unknownRatio}% fresh contextual expressions)
- Genre: ${genreLabel}
- Planned length: ${input.targetChapters} chapters, ~${input.wordsPerChapter} English words for Chapter 1 ONLY (do not dump later chapters)
- Include structured "chapterPlans" (3-4 events per chapter) and a spaced-repetition "vocabSyllabus" (~${budget.totalCoreWords} total core words, ~${budget.perChapterNew} new + ~${budget.perChapterRecycle} recycled per chapter)
- Write vivid scenes, memorable dialogue, natural multi-word phrases/collocations, and end Chapter 1 with an engaging hook!${
      targetPhrases.length > 0
        ? `\n- Naturally weave in 2-4 of these review phrases: ${targetPhrases.join(', ')}`
        : ''
    }${inlineAnnotations ? INLINE_ANNOTATION_RULES : ''}

Return STRICT JSON ONLY:
{
  "title": "Evocative English Novel Title",
  "description": "2句中文作品简介",
  "setting": "World & time setting (concise English/Chinese)",
  "characters": [
    { "name": "Name", "role": "主角/搭档/对手", "traits": "性格与动机简述" }
  ],
  "outline": ["Chapter 1 brief plot", "Chapter 2 brief plot", "..."],
  "chapterPlans": [
    { "chapter": 1, "title": "Chapter 1: ...", "events": ["Event 1", "Event 2", "Event 3"] }
  ],
  "vocabSyllabus": [
    { "word": "target expression", "meaning": "简明中文释义", "introduceChapter": 1, "recycleChapters": [2, 4] }
  ],
  "chapterTitle": "Chapter 1: ...",
  "paragraphs": ${paragraphsSchema},${
    inlineAnnotations
      ? '\n  "w": [["watch", "n.", "怀表；手表", "此处指银怀表而非动词观看"]],'
      : ''
  }
  "chapterSummary": "Concise 3-sentence plot summary of Chapter 1 (for next chapter handoff)",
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
    ttsPrefetchStarted: boolean;
    annotationQueued: boolean;
  }> {
    const parsed = extractJsonObject<{
      title?: string;
      description?: string;
      setting?: string;
      characters?: Array<{ name?: string; role?: string; traits?: string }>;
      outline?: string[];
      chapterPlans?: unknown;
      vocabSyllabus?: unknown;
      chapterTitle?: string;
      paragraphs?: unknown;
      annotatedParagraphs?: unknown;
      w?: unknown;
      glossary?: unknown;
      chapterSummary?: string;
      storySummary?: string;
      nextPlotHooks?: string[];
    }>(rawContent);

    const paragraphs = normalizeStudioParagraphs(parsed.paragraphs, parsed.annotatedParagraphs);
    if (paragraphs.length === 0) {
      throw new Error('AI 未返回小说第一章正文，请重试');
    }
    const glossary = normalizeRawGlossary(parsed.w ?? parsed.glossary);

    const title =
      parsed.title?.trim() || input.title?.trim() || `Untitled ${prepared.genreLabel} Novel`;
    const chapterTitle = parsed.chapterTitle?.trim() || 'Chapter 1';
    const description =
      parsed.description?.trim() ||
      `AI 依据 ${prepared.cefrLevel} 水平创作的 ${prepared.genreLabel} 连载小说。`;
    const levelTag = `${prepared.cefrLevel} · ${prepared.vocabSize}词`;

    const chapterPlans = normalizeChapterPlans(parsed.chapterPlans, input.targetChapters);
    const vocabSyllabus = normalizeVocabSyllabus(parsed.vocabSyllabus, input.targetChapters);
    const rawOutline = Array.isArray(parsed.outline)
      ? parsed.outline.map((o) => String(o).trim()).filter(Boolean)
      : [];
    const outline =
      rawOutline.length > 0
        ? rawOutline
        : chapterPlans.length > 0
          ? deriveOutlineFromChapterPlans(chapterPlans)
          : [];

    const fullTextLower = paragraphs
      .map((p) => (p.kind === 'plain' ? p.text : p.sentences.map((s) => s.text).join(' ')))
      .join(' ')
      .toLowerCase();
    const ch1SyllabusWords = vocabSyllabus
      .filter((v) => v.introduceChapter === 1)
      .map((v) => v.word);
    const usedReviewPhrases = collectUsedTrackingTerms(fullTextLower, [
      prepared.targetPhrases,
      ch1SyllabusWords
    ]);

    const chapterSummary =
      parsed.chapterSummary?.trim() ||
      parsed.storySummary?.trim() ||
      `Chapter 1 (${chapterTitle}) completed.`;
    const storySummary = parsed.storySummary?.trim() || chapterSummary;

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
            .filter((c) => c && typeof c === 'object' && c.name)
            .map((c) => ({
              name: String(c.name).trim(),
              role: String(c.role ?? '角色').trim(),
              traits: String(c.traits ?? '').trim()
            }))
        : [],
      outline,
      ...(chapterPlans.length > 0 ? { chapterPlans } : {}),
      ...(vocabSyllabus.length > 0 ? { vocabSyllabus } : {}),
      storySummary,
      lastChapterSummary: chapterSummary,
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
    let hasInlineAnnotations = false;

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

      const inserted = this.insertChapterAndSentences(bookId, 0, chapterTitle, paragraphs, glossary);
      chapterId = inserted.chapterId;
      hasInlineAnnotations = inserted.hasInlineAnnotations;

      db.prepare(
        `UPDATE books
         SET word_count = ?,
             preprocess_mode = CASE WHEN ? != 'none' THEN ? ELSE preprocess_mode END
         WHERE id = ?`
      ).run(inserted.wordCount, inserted.maxAnalyzedLevel, inserted.maxAnalyzedLevel, bookId);
      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) {
        db.exec('ROLLBACK');
      }
      throw err;
    }

    let annotationQueued = false;
    if (shouldAnnotate && !hasInlineAnnotations && chapterId) {
      annotationQueued = await this.scheduleChapterAnnotation(bookId, chapterId, 0);
    }

    const ttsPrefetchStarted =
      this.ttsService?.triggerAutoPrefetchIfEnabled(bookId, 0, {
        reason: 'ai_write',
        override: input.autoPrefetchTts
      }) ?? false;

    return {
      book: this.bookService.getBookDetail(bookId)!,
      usedReviewPhrases,
      ttsPrefetchStarted,
      annotationQueued
    };
  }

  async createNovel(input: CreateNovelInput): Promise<{
    book: BookDetail;
    usedReviewPhrases: string[];
    ttsPrefetchStarted: boolean;
    annotationQueued: boolean;
  }> {
    const ai = this.requireAi();
    const prepared = this.prepareNovelCreatePrompt(input);

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.strongModel,
      reasoningEffort: ai.strongReasoningEffort,
      messages: [
        { role: 'system', content: prepared.systemPrompt },
        { role: 'user', content: prepared.userPrompt }
      ],
      temperature: 0.82,
      stream: true,
      timeoutMs: Math.max(ai.timeoutMs, 120000),
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

    return this.persistNovelCreateFromRaw(input, completion.content, prepared);
  }

  private prepareNovelContinuePrompt(
    bookId: string,
    input: ContinueNovelInput,
    inlineAnnotations = false
  ) {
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
    const { chapterPlan, newVocab, recycleVocab } = getChapterSyllabusSlice(
      bible,
      nextChapterNumber
    );
    const paragraphsSchema = inlineAnnotations
      ? INLINE_PARAGRAPHS_SCHEMA
      : '["Paragraph 1...", "Paragraph 2...", "..."]';

    const prevChapter =
      nextChapterNumber >= 2
        ? (this.dbCtx.db
            .prepare(
              'SELECT title, raw_text FROM chapters WHERE book_id = ? ORDER BY chapter_index DESC LIMIT 1'
            )
            .get(bookId) as { title: string; raw_text: string } | undefined)
        : undefined;

    const prevEnding = prevChapter
      ? prevChapter.raw_text.split(/\n{2,}/).slice(-2).join('\n\n').slice(-1200)
      : '';

    const formatVocab = (items: StoryVocabTarget[]) =>
      items.map((v) => (v.meaning ? `${v.word} (${v.meaning})` : v.word)).join(', ');

    const vocabDirectives: string[] = [];
    if (newVocab.length > 0) {
      vocabDirectives.push(
        `- NEW TARGET VOCABULARY for Chapter ${nextChapterNumber} (MUST introduce naturally with clear context clues): ${formatVocab(newVocab)}`
      );
    }
    if (recycleVocab.length > 0) {
      vocabDirectives.push(
        `- RECYCLED VOCABULARY from earlier chapters (MUST weave back in naturally for spaced repetition): ${formatVocab(recycleVocab)}`
      );
    }
    if (targetPhrases.length > 0) {
      vocabDirectives.push(
        `- Naturally weave in 2-4 of these learner review phrases: ${targetPhrases.join(', ')}`
      );
    }

    const alreadyExplainedTerms =
      nextChapterNumber >= 2 && inlineAnnotations
        ? this.collectBookExplainedTerms(bookId, 40)
        : [];

    const systemPrompt = `You are continuing the serialized graded-reader English novel "${existing.title}" by writing ONLY Chapter ${nextChapterNumber} of ${bible.targetChapters}.
Maintain 100% continuity of characters, tone, and plot while strictly following:
- Scope: Write ONLY Chapter ${nextChapterNumber} (~${wordsTarget} English words across 5-8 paragraphs). NEVER dump multiple chapters or skip ahead to future chapters in one response.
- CEFR Level: ${bible.cefrLevel} (approx. ${bible.vocabSize} words)
- Include natural, idiomatic English phrases & collocations suitable for Chunk Reading${
      vocabDirectives.length > 0 ? `\n${vocabDirectives.join('\n')}` : ''
    }${inlineAnnotations ? INLINE_ANNOTATION_RULES : ''}${
      alreadyExplainedTerms.length > 0
        ? `\n- Already explained in earlier chapters of this novel (SKIP in "w" and "p" unless their meaning clearly shifts here): ${alreadyExplainedTerms.join(', ')}`
        : ''
    }

Return STRICT JSON ONLY:
{
  "chapterTitle": "${chapterPlan?.title ? chapterPlan.title.replace(/"/g, '\\"') : `Chapter ${nextChapterNumber}: ...`}",
  "paragraphs": ${paragraphsSchema},${
    inlineAnnotations
      ? '\n  "w": [["watch", "n.", "怀表；手表", "此处指银怀表而非动词观看"]],'
      : ''
  }
  "chapterSummary": "Concise 3-sentence plot summary of Chapter ${nextChapterNumber} (for next chapter handoff)",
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
      chapterPlan
        ? `- Planned Chapter ${nextChapterNumber} (${chapterPlan.title}) Key Events:\n${chapterPlan.events.map((ev, i) => `  ${i + 1}. ${ev}`).join('\n')}`
        : bible.outline.length > 0
          ? `- Planned Outline: ${bible.outline.join(' | ')}`
          : '',
      nextChapterNumber >= 2 && bible.lastChapterSummary?.trim()
        ? `- Previous Chapter (Chapter ${nextChapterNumber - 1}) 3-Sentence Summary: ${bible.lastChapterSummary.trim()}`
        : '',
      nextChapterNumber >= 2 && bible.storySummary?.trim()
        ? `- Cumulative Story So Far: ${bible.storySummary.trim()}`
        : '',
      nextChapterNumber >= 2 && prevEnding
        ? `- Ending of previous chapter (${prevChapter?.title}):\n${prevEnding}`
        : '',
      nextChapterNumber === 1
        ? `- This is Chapter 1 (opening chapter from the Master Outline). Establish the world, introduce the lead characters, and execute every Chapter 1 event.`
        : '',
      input.directionHint?.trim()
        ? `- Reader's chosen direction for Chapter ${nextChapterNumber}: ${input.directionHint.trim()}`
        : `- Write ONLY Chapter ${nextChapterNumber} of ${bible.targetChapters}, advancing smoothly.`
    ]
      .filter(Boolean)
      .join('\n');

    return {
      existing,
      bible,
      nextChapterIndex,
      nextChapterNumber,
      targetPhrases,
      chapterPlan,
      newVocab,
      recycleVocab,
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
    ttsPrefetchStarted: boolean;
    annotationQueued: boolean;
  }> {
    const parsed = extractJsonObject<{
      chapterTitle?: string;
      paragraphs?: unknown;
      annotatedParagraphs?: unknown;
      w?: unknown;
      glossary?: unknown;
      chapterSummary?: string;
      updatedSummary?: string;
      nextPlotHooks?: string[];
    }>(rawContent);

    const paragraphs = normalizeStudioParagraphs(parsed.paragraphs, parsed.annotatedParagraphs);
    if (paragraphs.length === 0) {
      throw new Error('AI 未返回续写章节内容，请重试');
    }
    const glossary = normalizeRawGlossary(parsed.w ?? parsed.glossary);

    const { bible, nextChapterIndex, nextChapterNumber, targetPhrases, newVocab, recycleVocab } =
      prepared;
    const chapterTitle =
      parsed.chapterTitle?.trim() || prepared.chapterPlan?.title || `Chapter ${nextChapterNumber}`;
    const fullTextLower = paragraphs
      .map((p) => (p.kind === 'plain' ? p.text : p.sentences.map((s) => s.text).join(' ')))
      .join(' ')
      .toLowerCase();
    const usedReviewPhrases = collectUsedTrackingTerms(fullTextLower, [
      targetPhrases,
      newVocab.map((v) => v.word),
      recycleVocab.map((v) => v.word)
    ]);

    const chapterSummary =
      parsed.chapterSummary?.trim() ||
      parsed.updatedSummary?.trim() ||
      `Chapter ${nextChapterNumber} (${chapterTitle}) completed.`;
    const storySummary =
      parsed.updatedSummary?.trim() ||
      (bible.storySummary ? `${bible.storySummary}\n${chapterSummary}` : chapterSummary);

    const nextBible: StoryBible = {
      ...bible,
      storySummary,
      lastChapterSummary: chapterSummary,
      nextPlotHooks:
        Array.isArray(parsed.nextPlotHooks) && parsed.nextPlotHooks.length > 0
          ? parsed.nextPlotHooks.map((h) => String(h).trim()).filter(Boolean).slice(0, 3)
          : bible.nextPlotHooks,
      targetPhrasesUsed: Array.from(new Set([...bible.targetPhrasesUsed, ...usedReviewPhrases]))
    };

    const db = this.dbCtx.db;
    let chapterId = '';
    let actualChapterIndex = nextChapterIndex;
    let hasInlineAnnotations = false;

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
        paragraphs,
        glossary
      );
      chapterId = inserted.chapterId;
      hasInlineAnnotations = inserted.hasInlineAnnotations;

      const nextBookMode =
        inserted.maxAnalyzedLevel !== 'none' &&
        !meetsAnalysisLevel(prepared.existing.preprocessMode, inserted.maxAnalyzedLevel)
          ? inserted.maxAnalyzedLevel
          : prepared.existing.preprocessMode;

      db.prepare(
        `UPDATE books
         SET total_chapters = total_chapters + 1,
             word_count = word_count + ?,
             story_bible_json = ?,
             preprocess_mode = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(inserted.wordCount, JSON.stringify(nextBible), nextBookMode, bookId);

      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) {
        db.exec('ROLLBACK');
      }
      throw err;
    }

    const shouldAnnotate =
      Boolean(input.annotateChunks) && isAiReady(this.settingsService.getAiRuntimeConfig());
    let annotationQueued = false;
    if (shouldAnnotate && !hasInlineAnnotations && chapterId) {
      annotationQueued = await this.scheduleChapterAnnotation(bookId, chapterId, actualChapterIndex);
    }

    const ttsPrefetchStarted =
      this.ttsService?.triggerAutoPrefetchIfEnabled(bookId, actualChapterIndex, {
        reason: 'ai_write',
        override: input.autoPrefetchTts
      }) ?? false;

    return {
      book: this.bookService.getBookDetail(bookId)!,
      newChapterIndex: actualChapterIndex,
      usedReviewPhrases,
      ttsPrefetchStarted,
      annotationQueued
    };
  }

  async continueNovelChapter(
    bookId: string,
    input: ContinueNovelInput
  ): Promise<{
    book: BookDetail;
    newChapterIndex: number;
    usedReviewPhrases: string[];
    ttsPrefetchStarted: boolean;
    annotationQueued: boolean;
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
        reasoningEffort: ai.strongReasoningEffort,
        messages: [
          { role: 'system', content: prepared.systemPrompt },
          { role: 'user', content: prepared.userPrompt }
        ],
        temperature: 0.8,
        stream: true,
        timeoutMs: Math.max(ai.timeoutMs, 120000),
        responseFormatJson: true,
        fetchImpl: this.fetchImpl
      });

      return await this.persistNovelContinueFromRaw(bookId, input, completion.content, prepared);
    } finally {
      this.continuingBooks.delete(bookId);
    }
  }

  buildWebPrompt(task: StudioWebTaskInput): StudioWebPromptResponse {
    const inlineAnnotations = task.params.annotateChunks !== false;

    if (task.kind === 'article') {
      const prepared = this.prepareArticlePrompt(task.params, inlineAnnotations);
      return {
        kind: 'article',
        titleHint: prepared.titleHint,
        prompt: formatWebStudioPrompt(prepared.systemPrompt, prepared.userPrompt),
        targetReviewPhrases: prepared.targetPhrases,
        recommendedModelHint: MODEL_HINTS.article
      };
    }

    if (task.kind === 'novel_outline') {
      const prepared = this.prepareNovelOutlinePrompt(task.params);
      return {
        kind: 'novel_outline',
        titleHint: prepared.titleHint,
        prompt: formatWebStudioPrompt(prepared.systemPrompt, prepared.userPrompt),
        targetReviewPhrases: prepared.targetPhrases,
        recommendedModelHint: MODEL_HINTS.novel_outline
      };
    }

    if (task.kind === 'novel_create') {
      const prepared = this.prepareNovelCreatePrompt(task.params, inlineAnnotations);
      return {
        kind: 'novel_create',
        titleHint: prepared.titleHint,
        prompt: formatWebStudioPrompt(prepared.systemPrompt, prepared.userPrompt),
        targetReviewPhrases: prepared.targetPhrases,
        recommendedModelHint: MODEL_HINTS.novel_create
      };
    }

    const prepared = this.prepareNovelContinuePrompt(task.bookId, task.params, inlineAnnotations);
    return {
      kind: 'novel_continue',
      titleHint: prepared.titleHint,
      prompt: formatWebStudioPrompt(prepared.systemPrompt, prepared.userPrompt),
      targetReviewPhrases: prepared.targetPhrases,
      nextChapterNumber: prepared.nextChapterNumber,
      chapterNewVocab: prepared.newVocab.map((v) => v.word),
      chapterRecycleVocab: prepared.recycleVocab.map((v) => v.word),
      chapterPlannedEvents: prepared.chapterPlan?.events ?? [],
      recommendedModelHint: MODEL_HINTS.novel_continue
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
        usedReviewPhrases: created.usedReviewPhrases,
        ttsPrefetchStarted: created.ttsPrefetchStarted,
        annotationQueued: created.annotationQueued
      };
    }

    if (task.kind === 'novel_outline') {
      const prepared = this.prepareNovelOutlinePrompt(task.params);
      const created = this.persistNovelOutlineFromRaw(task.params, rawResponse, prepared);
      return {
        kind: 'novel_outline',
        book: created.book,
        chapterIndex: -1,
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
        usedReviewPhrases: created.usedReviewPhrases,
        ttsPrefetchStarted: created.ttsPrefetchStarted,
        annotationQueued: created.annotationQueued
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
        usedReviewPhrases: created.usedReviewPhrases,
        ttsPrefetchStarted: created.ttsPrefetchStarted,
        annotationQueued: created.annotationQueued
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
