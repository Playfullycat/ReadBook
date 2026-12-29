import crypto from 'node:crypto';
import {
  joinTokens,
  type CompleteTrainingSessionInput,
  type DailyCalendarCell,
  type DailyTrainingOverview,
  type SentenceChunk,
  type SentencePhrase,
  type SentenceRecord,
  type TrainingPacerChunk,
  type TrainingPhraseCard,
  type TrainingSessionRecord,
  type TrainingSlashItem,
  type TrainingTrendPoint,
  type WorkoutPlan
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import type { SettingsService } from './settings.service.js';
import type { BookService } from './book.service.js';
import { AnalysisService, isAiReady } from './analysis.service.js';
import type { VocabService } from './vocab.service.js';
import {
  alignChunksToTokens,
  alignPhrasesToTokens,
  analyzeSentencesBatchWithAi,
  buildLocalFallbackAnalysis,
  extractJsonObject
} from '../lib/chunk-analyzer.js';
import { createChatCompletion } from '../lib/ai-client.js';
import { detectLocalPhrasesInTokens } from '../lib/local-phrases.js';
import { countWords, splitSentences, tokenizeSentence } from '../lib/text-parser.js';

interface CuratedPassage {
  title: string;
  paragraphs: string[];
}

const CURATED_DAILY_PASSAGES: CuratedPassage[] = [
  {
    title: 'How Semantic Chunks Unlock Fluent Reading',
    paragraphs: [
      'Every weekday morning, the meeting group spent five minutes practicing chunk reading before diving into long English reports. In light of their busy schedules, they wanted a method that would pay off in the long run without requiring hours of rote memorization.',
      'Instead of stopping at every unfamiliar word, they trained their eyes to take advantage of natural meaning groups. Whenever a fixed expression like "move forward" or "make sense of" appeared, they absorbed it at once as a single image.',
      'Little by little, their reading speed climbed from 150 to 240 words per minute. At the end of the day, fluent reading depends on seeing ideas in motion rather than decoding isolated pieces.'
    ]
  },
  {
    title: 'Small Habits That Reshape Complex Work',
    paragraphs: [
      'When teams try to figure out why ambitious projects stall, they often focus on grand strategy and lose track of small daily routines. Yet researchers point out that tiny shared habits play a crucial role in long-term performance.',
      'For instance, starting a meeting with a two-minute summary helps everyone stay aligned and come up with sharper questions. Rather than burning through attention on scattered details, the group can deal with core decisions right away.',
      'In the long run, clear communication routines turn out to save far more time than working late into the night.'
    ]
  },
  {
    title: 'Reading Ahead Without Going Back',
    paragraphs: [
      'One hidden habit slows down almost every second-language reader: jumping backward to re-read words they have already seen. Even though backtracking feels reassuring at first, it interrupts comprehension and breaks the natural rhythm of English.',
      'As a result, using a visual chunk pacer can bring about a noticeable shift within just a few days. By nudging your gaze steadily from left to right, the pacer encourages your working memory to trust context and keep moving forward.',
      'Sooner or later, you stop translating word by word and start hearing English directly as flowing thought.'
    ]
  }
];

function formatLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(date: Date, delta: number): Date {
  const copy = new Date(date.getTime());
  copy.setDate(copy.getDate() + delta);
  return copy;
}

function buildPacerChunksFromSentences(
  items: Array<{
    tokens: string[];
    chunks: SentenceChunk[];
    paragraphEnd: boolean;
  }>
): { totalWords: number; chunks: TrainingPacerChunk[] } {
  const pacerChunks: TrainingPacerChunk[] = [];
  let totalWords = 0;

  for (const item of items) {
    const chunks =
      item.chunks.length > 0
        ? item.chunks
        : [{ start: 0, end: Math.max(0, item.tokens.length - 1) }];

    chunks.forEach((ch, idx) => {
      const text = joinTokens(item.tokens.slice(ch.start, ch.end + 1)).trim();
      if (!text) return;
      const wc = Math.max(1, countWords(text));
      totalWords += wc;
      const isSentenceEnd = idx === chunks.length - 1;
      pacerChunks.push({
        text,
        gloss: ch.gloss,
        wordCount: wc,
        sentenceEnd: isSentenceEnd,
        paragraphEnd: isSentenceEnd && item.paragraphEnd
      });
    });
  }

  return { totalWords, chunks: pacerChunks };
}

function selectSlashCandidateSentences(sentences: SentenceRecord[], limit: number): SentenceRecord[] {
  // Prefer sentences with 10..26 words so manual chunking is engaging and meaningful
  const scored = sentences.map((s, order) => {
    const wc = countWords(s.text);
    const idealPenalty = wc >= 10 && wc <= 26 ? 0 : wc < 10 ? (10 - wc) * 3 : (wc - 26) * 2;
    const phraseBonus = (s.phrases?.length ?? 0) > 0 ? -5 : 0;
    return { s, score: idealPenalty + phraseBonus, order };
  });

  return scored
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .slice(0, limit)
    .sort((a, b) => a.order - b.order)
    .map((x) => x.s);
}

export class TrainingService {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly settingsService: SettingsService,
    private readonly bookService: BookService,
    private readonly analysisService: AnalysisService,
    private readonly vocabService: VocabService,
    private readonly fetchImpl?: typeof fetch
  ) {}

  async buildPreReadingWorkout(
    bookId: string,
    chapterIndex: number,
    durationMinutes = 3
  ): Promise<WorkoutPlan> {
    const content = this.bookService.getChapterContent(bookId, chapterIndex);
    if (!content) {
      throw new Error('章节不存在，无法生成阅读前热身');
    }

    const allSentences: Array<SentenceRecord & { paragraphEnd: boolean }> = [];
    for (const para of content.paragraphs) {
      para.sentences.forEach((s, idx) => {
        allSentences.push({
          ...s,
          paragraphEnd: idx === para.sentences.length - 1
        });
      });
    }

    if (allSentences.length === 0) {
      throw new Error('该章节暂无可用句子');
    }

    const phraseLimit = durationMinutes >= 5 ? 8 : durationMinutes <= 2 ? 4 : 6;
    const slashLimit = durationMinutes >= 5 ? 4 : durationMinutes <= 2 ? 2 : 3;
    const pacerTargetWords = durationMinutes >= 5 ? 210 : durationMinutes <= 2 ? 100 : 150;

    // Pick opening sentences for pacer + good slash candidates
    const pacerSentences: Array<SentenceRecord & { paragraphEnd: boolean }> = [];
    let pacerWords = 0;
    for (const s of allSentences) {
      pacerSentences.push(s);
      pacerWords += countWords(s.text);
      if (pacerWords >= pacerTargetWords && pacerSentences.length >= 3) {
        break;
      }
    }

    // If chapter isn't preprocessed yet & AI is configured, run 1 quick batch for up to 5 warm-up sentences!
    const ai = this.settingsService.getAiRuntimeConfig();
    const unanalyzedWarmup = pacerSentences
      .filter((s) => s.analyzedLevel === 'none')
      .slice(0, 5);

    if (unanalyzedWarmup.length > 0 && isAiReady(ai)) {
      try {
        const batchMap = await analyzeSentencesBatchWithAi({
          sentences: unanalyzedWarmup.map((s) => ({
            id: s.id,
            text: s.text,
            tokens: s.tokens
          })),
          mode: 'standard',
          baseUrl: ai.baseUrl,
          apiKey: ai.apiKey,
          model: ai.fastModel,
          reasoningEffort: ai.fastReasoningEffort,
          timeoutMs: Math.min(ai.timeoutMs, 25000),
          fetchImpl: this.fetchImpl
        });

        for (const s of unanalyzedWarmup) {
          const analyzed = batchMap.get(s.id);
          if (analyzed) {
            const saved = this.analysisService.saveSentenceAnalysis(s.id, analyzed, 'standard');
            if (saved) {
              Object.assign(s, saved);
            }
          }
        }
        this.analysisService.recomputeChapterAndBookStatus(content.chapter.id);
      } catch {
        // Silently degrade to deterministic local fallback below so warm-up never blocks reading!
      }
    }

    // Ensure every sentence used in warm-up has usable chunks & phrases
    const enrich = (s: SentenceRecord): { chunks: SentenceChunk[]; phrases: SentencePhrase[] } => {
      const existingChunks =
        s.activeChunkSource === 'user' && s.userChunks ? s.userChunks : s.aiChunks;
      const existingPhrases = s.phrases;
      if (existingChunks && existingChunks.length > 0) {
        const phrases =
          existingPhrases && existingPhrases.length > 0
            ? existingPhrases
            : detectLocalPhrasesInTokens(s.tokens);
        return { chunks: existingChunks, phrases };
      }
      const fallback = buildLocalFallbackAnalysis({ id: s.id, text: s.text, tokens: s.tokens });
      return { chunks: fallback.chunks, phrases: fallback.phrases };
    };

    // 1. Collect deduplicated chapter phrases
    const phraseCards: TrainingPhraseCard[] = [];
    const seenPhrase = new Set<string>();
    for (const s of allSentences) {
      const { phrases } = enrich(s);
      for (const ph of phrases) {
        const key = ph.lemma.toLowerCase();
        if (seenPhrase.has(key)) continue;
        seenPhrase.add(key);
        phraseCards.push({
          id: `${s.id}:${ph.start}:${ph.end}`,
          text: ph.text,
          lemma: ph.lemma,
          type: ph.type,
          meaning: ph.meaning,
          note: ph.note,
          contextSentence: s.text,
          source: 'chapter'
        });
        if (phraseCards.length >= phraseLimit) break;
      }
      if (phraseCards.length >= phraseLimit) break;
    }

    // 2. Select Chunk Slashing warm-up sentences
    const slashPool = pacerSentences.length >= slashLimit ? pacerSentences : allSentences;
    const slashSelected = selectSlashCandidateSentences(slashPool, slashLimit);
    const slashItems: TrainingSlashItem[] = slashSelected.map((s) => {
      const { chunks, phrases } = enrich(s);
      return {
        id: s.id,
        sentenceId: s.id,
        text: s.text,
        tokens: s.tokens,
        aiChunks: chunks,
        phrases,
        translation: s.translation
      };
    });

    // 3. Build Chunk Pacer items
    const pacer = buildPacerChunksFromSentences(
      pacerSentences.map((s) => {
        const { chunks } = enrich(s);
        return {
          tokens: s.tokens,
          chunks,
          paragraphEnd: s.paragraphEnd
        };
      })
    );

    return {
      kind: 'pre_reading',
      title: `阅读前 ${durationMinutes} 分钟意群热身`,
      subtitle: `${content.book.title} · ${content.chapter.title}`,
      estimatedMinutes: durationMinutes,
      dateKey: formatLocalDateKey(),
      bookId: content.book.id,
      bookTitle: content.book.title,
      chapterId: content.chapter.id,
      chapterIndex: content.chapter.chapterIndex,
      chapterTitle: content.chapter.title,
      phrases: phraseCards,
      slashItems,
      pacer: {
        title: content.chapter.title,
        totalWords: pacer.totalWords,
        chunks: pacer.chunks
      }
    };
  }

  private async generateAiDailyPassage(): Promise<{
    title: string;
    sentences: Array<{
      text: string;
      tokens: string[];
      chunks: SentenceChunk[];
      phrases: SentencePhrase[];
      translation: string | null;
      paragraphEnd: boolean;
    }>;
  } | null> {
    const ai = this.settingsService.getAiRuntimeConfig();
    if (!isAiReady(ai)) return null;

    const vocabProfile = this.settingsService.getVocabProfile();
    const dueVocab = this.vocabService.listItems({ dueOnly: true, limit: 5 }).items;
    const targetPhrases = dueVocab.map((v) => v.text);

    const systemPrompt = `You are an English Chunk Reading coach creating a short daily reading drill for a Chinese learner.
Write a fresh, engaging 2-paragraph English mini-passage (~130-165 words, 6-8 sentences total) matched to CEFR ${vocabProfile.cefrLevel} (~${vocabProfile.vocabSize} words).
Naturally include useful multi-word phrases & collocations${
      targetPhrases.length > 0 ? ` (try to weave in some of: ${targetPhrases.join(', ')})` : ''
    }.
Return STRICT JSON ONLY:
{
  "title": "Short English Title",
  "paragraphs": [
    [
      {
        "text": "Full English sentence.",
        "chunks": [{ "text": "...", "role": "主语/动作/状语", "gloss": "意群顺译" }],
        "phrases": [{ "text": "multi-word phrase", "lemma": "...", "type": "词组类型", "meaning": "中文语境释义", "note": "简短提示" }],
        "translation": "自然中文句译"
      }
    ]
  ]
}`;

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.fastModel,
      reasoningEffort: ai.fastReasoningEffort,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `Create today's (${formatLocalDateKey()}) daily chunk reading mini-passage.`
        }
      ],
      temperature: 0.7,
      timeoutMs: ai.timeoutMs,
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

    const parsed = extractJsonObject<{
      title?: string;
      paragraphs?: Array<
        Array<{
          text?: string;
          chunks?: Array<{ text?: string; role?: string; gloss?: string }>;
          phrases?: Array<{
            text?: string;
            lemma?: string;
            type?: string;
            meaning?: string;
            note?: string;
          }>;
          translation?: string;
        }>
      >;
    }>(completion.content);

    if (!Array.isArray(parsed.paragraphs) || parsed.paragraphs.length === 0) {
      return null;
    }

    const sentences: Array<{
      text: string;
      tokens: string[];
      chunks: SentenceChunk[];
      phrases: SentencePhrase[];
      translation: string | null;
      paragraphEnd: boolean;
    }> = [];

    for (const para of parsed.paragraphs) {
      if (!Array.isArray(para)) continue;
      para.forEach((rawSent, idx) => {
        const text = rawSent.text?.trim();
        if (!text) return;
        const tokens = tokenizeSentence(text);
        if (tokens.length < 3) return;
        const chunks = alignChunksToTokens(tokens, rawSent.chunks);
        const phrases = alignPhrasesToTokens(tokens, rawSent.phrases, true);
        sentences.push({
          text,
          tokens,
          chunks,
          phrases,
          translation: rawSent.translation?.trim() || null,
          paragraphEnd: idx === para.length - 1
        });
      });
    }

    if (sentences.length < 3) return null;

    return {
      title: parsed.title?.trim() || 'Daily AI Chunk Reading',
      sentences
    };
  }

  async buildDailyWorkout(options: {
    useAiPassage?: boolean;
    durationMinutes?: number;
  } = {}): Promise<WorkoutPlan> {
    const durationMinutes = options.durationMinutes ?? 4;
    const todayKey = formatLocalDateKey();

    // 1. Phrase Review Deck: prioritize due SRS items from Phrasebook, then recent vocab items
    const dueRes = this.vocabService.listItems({ dueOnly: true, limit: 6 });
    const recentRes = dueRes.items.length < 6 ? this.vocabService.listItems({ limit: 8 }) : dueRes;

    const phrases: TrainingPhraseCard[] = [];
    const seen = new Set<string>();

    for (const v of [...dueRes.items, ...recentRes.items]) {
      const key = v.text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      phrases.push({
        id: `vocab:${v.id}`,
        vocabId: v.id,
        text: v.text,
        lemma: v.lemma,
        type: v.kind === 'chunk' ? '收藏意群' : v.kind === 'phrase' ? '收藏词组' : '收藏单词',
        meaning: v.meaning,
        note: v.note || undefined,
        contextSentence: v.contextSentence,
        source: 'vocab_srs'
      });
      if (phrases.length >= 6) break;
    }

    // 2. Passage source: AI fresh passage (if requested) -> user's active book -> curated daily bank
    let passageTitle = '';
    let passageSentences: Array<{
      id: string;
      sentenceId?: string;
      text: string;
      tokens: string[];
      chunks: SentenceChunk[];
      phrases: SentencePhrase[];
      translation: string | null;
      paragraphEnd: boolean;
    }> = [];

    if (options.useAiPassage) {
      const aiPassage = await this.generateAiDailyPassage();
      if (!aiPassage) {
        throw new Error('未能生成 AI 今日短文，请确认已在「系统设置」配置可用的 AI 接口');
      }
      passageTitle = aiPassage.title;
      passageSentences = aiPassage.sentences.map((s, idx) => ({
        id: `ai-daily-${idx}`,
        ...s
      }));
    } else {
      // Try drawing a chunk of ~150 words from user's most recently read book
      const books = this.bookService.listBooks();
      if (books.length > 0) {
        const activeBook = books[0];
        const ch = this.bookService.getChapterContent(activeBook.id, activeBook.lastChapterIndex);
        if (ch && ch.paragraphs.length > 0) {
          passageTitle = `${activeBook.title} · ${ch.chapter.title}`;
          let words = 0;
          for (const para of ch.paragraphs) {
            para.sentences.forEach((s, idx) => {
              if (words >= 175 && passageSentences.length >= 4) return;
              const existingChunks =
                s.activeChunkSource === 'user' && s.userChunks ? s.userChunks : s.aiChunks;
              const fallback = buildLocalFallbackAnalysis({
                id: s.id,
                text: s.text,
                tokens: s.tokens
              });
              const chunks = existingChunks && existingChunks.length > 0 ? existingChunks : fallback.chunks;
              const phList =
                s.phrases && s.phrases.length > 0 ? s.phrases : fallback.phrases;
              passageSentences.push({
                id: s.id,
                sentenceId: s.id,
                text: s.text,
                tokens: s.tokens,
                chunks,
                phrases: phList,
                translation: s.translation,
                paragraphEnd: idx === para.sentences.length - 1
              });
              words += countWords(s.text);
            });
            if (words >= 175 && passageSentences.length >= 4) break;
          }
        }
      }

      if (passageSentences.length < 3) {
        const dayIndex =
          Math.floor(Date.parse(`${todayKey}T00:00:00Z`) / 86_400_000) %
          CURATED_DAILY_PASSAGES.length;
        const curated = CURATED_DAILY_PASSAGES[dayIndex];
        passageTitle = curated.title;
        passageSentences = [];

        curated.paragraphs.forEach((paraText, pIdx) => {
          const sents = splitSentences(paraText);
          sents.forEach((text, sIdx) => {
            const tokens = tokenizeSentence(text);
            const fallback = buildLocalFallbackAnalysis({
              id: `curated-${pIdx}-${sIdx}`,
              text,
              tokens
            });
            passageSentences.push({
              id: `curated-${pIdx}-${sIdx}`,
              text,
              tokens,
              chunks: fallback.chunks,
              phrases: fallback.phrases,
              translation: null,
              paragraphEnd: sIdx === sents.length - 1
            });
          });
        });
      }
    }

    // Top up phrases from passage if Phrasebook has fewer than 5 items
    if (phrases.length < 5) {
      for (const s of passageSentences) {
        for (const ph of s.phrases) {
          const key = ph.lemma.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          phrases.push({
            id: `daily-ph:${s.id}:${ph.start}`,
            text: ph.text,
            lemma: ph.lemma,
            type: ph.type,
            meaning: ph.meaning,
            note: ph.note,
            contextSentence: s.text,
            source: options.useAiPassage ? 'ai' : 'curated'
          });
          if (phrases.length >= 6) break;
        }
        if (phrases.length >= 6) break;
      }
    }

    // Pick up to 3-4 engaging sentences for manual chunk slashing challenge
    const slashCandidates = [...passageSentences]
      .filter((s) => countWords(s.text) >= 8)
      .slice(0, 4);

    const slashItems: TrainingSlashItem[] = (
      slashCandidates.length > 0 ? slashCandidates : passageSentences.slice(0, 3)
    ).map((s) => ({
      id: s.id,
      sentenceId: s.sentenceId,
      text: s.text,
      tokens: s.tokens,
      aiChunks: s.chunks,
      phrases: s.phrases,
      translation: s.translation
    }));

    const pacer = buildPacerChunksFromSentences(
      passageSentences.map((s) => ({
        tokens: s.tokens,
        chunks: s.chunks,
        paragraphEnd: s.paragraphEnd
      }))
    );

    return {
      kind: 'daily',
      title: options.useAiPassage ? '每日 AI 定制意群训练' : '每日意群阅读训练',
      subtitle: `${todayKey} · 词组回忆 + 意群切分 + 节奏视读`,
      estimatedMinutes: durationMinutes,
      dateKey: todayKey,
      phrases,
      slashItems,
      pacer: {
        title: passageTitle,
        totalWords: pacer.totalWords,
        chunks: pacer.chunks
      }
    };
  }

  markPreReadingSkipped(bookId: string, chapterIndex: number): boolean {
    const res = this.dbCtx.db
      .prepare(
        `UPDATE chapters
         SET pre_reading_done = 1, updated_at = datetime('now')
         WHERE book_id = ? AND chapter_index = ?`
      )
      .run(bookId, chapterIndex);
    return Number(res.changes) > 0;
  }

  completeSession(input: CompleteTrainingSessionInput): {
    session: TrainingSessionRecord;
    overview: DailyTrainingOverview;
  } {
    const id = crypto.randomUUID();
    const dateKey = formatLocalDateKey();
    const validBookId =
      input.bookId &&
      this.dbCtx.db.prepare('SELECT 1 FROM books WHERE id = ?').get(input.bookId)
        ? input.bookId
        : null;
    const validChapterId =
      input.chapterId &&
      this.dbCtx.db.prepare('SELECT 1 FROM chapters WHERE id = ?').get(input.chapterId)
        ? input.chapterId
        : null;

    this.dbCtx.db
      .prepare(
        `INSERT INTO training_sessions (
           id, type, book_id, chapter_id, date_key,
           duration_sec, wpm_score, chunk_accuracy, phrases_reviewed, details_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.type,
        validBookId,
        validChapterId,
        dateKey,
        input.durationSec,
        input.wpmScore,
        Math.round(input.chunkAccuracy * 10) / 10,
        input.phrasesReviewed,
        input.details ? JSON.stringify(input.details) : null
      );

    if (input.type === 'pre_reading' && validChapterId) {
      this.dbCtx.db
        .prepare(
          `UPDATE chapters
           SET pre_reading_done = 1, updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(validChapterId);
    }

    const overview = this.getDailyOverview();
    const session = overview.recentSessions.find((s) => s.id === id) ?? {
      id,
      type: input.type,
      bookId: validBookId,
      bookTitle: null,
      chapterId: validChapterId,
      chapterIndex: null,
      chapterTitle: null,
      dateKey,
      durationSec: input.durationSec,
      wpmScore: input.wpmScore,
      chunkAccuracy: input.chunkAccuracy,
      phrasesReviewed: input.phrasesReviewed,
      completedAt: new Date().toISOString()
    };

    return { session, overview };
  }

  getDailyOverview(): DailyTrainingOverview {
    const today = new Date();
    const todayKey = formatLocalDateKey(today);

    const allSessions = this.dbCtx.db
      .prepare(
        `SELECT
           t.id,
           t.type,
           t.book_id,
           b.title AS book_title,
           t.chapter_id,
           c.chapter_index AS chapter_index,
           c.title AS chapter_title,
           t.date_key,
           t.duration_sec,
           t.wpm_score,
           t.chunk_accuracy,
           t.phrases_reviewed,
           t.completed_at
         FROM training_sessions t
         LEFT JOIN books b ON b.id = t.book_id
         LEFT JOIN chapters c ON c.id = t.chapter_id
         ORDER BY t.completed_at DESC`
      )
      .all() as Array<{
      id: string;
      type: 'pre_reading' | 'daily';
      book_id: string | null;
      book_title: string | null;
      chapter_id: string | null;
      chapter_index: number | null;
      chapter_title: string | null;
      date_key: string;
      duration_sec: number;
      wpm_score: number;
      chunk_accuracy: number;
      phrases_reviewed: number;
      completed_at: string;
    }>;

    // Group by date_key
    const byDate = new Map<
      string,
      { sessions: number; bestWpm: number; accSum: number; accCount: number }
    >();
    let wpmSum = 0;
    let wpmCount = 0;
    let accSum = 0;
    let accCount = 0;

    for (const s of allSessions) {
      const wpm = Number(s.wpm_score);
      const acc = Number(s.chunk_accuracy);
      if (wpm > 0) {
        wpmSum += wpm;
        wpmCount++;
      }
      if (acc > 0) {
        accSum += acc;
        accCount++;
      }

      const cur = byDate.get(s.date_key) ?? {
        sessions: 0,
        bestWpm: 0,
        accSum: 0,
        accCount: 0
      };
      cur.sessions++;
      if (wpm > cur.bestWpm) cur.bestWpm = wpm;
      if (acc > 0) {
        cur.accSum += acc;
        cur.accCount++;
      }
      byDate.set(s.date_key, cur);
    }

    const completedToday = byDate.has(todayKey);

    let currentStreak = 0;
    const startOffset = completedToday ? 0 : -1;
    for (let offset = startOffset; ; offset--) {
      const key = formatLocalDateKey(addDays(today, offset));
      if (byDate.has(key)) {
        currentStreak++;
      } else {
        break;
      }
    }

    // Longest streak across all distinct dates
    const sortedDates = Array.from(byDate.keys()).sort();
    let longestStreak = 0;
    let run = 0;
    let prevTime: number | null = null;
    for (const key of sortedDates) {
      const t = new Date(key + 'T00:00:00Z').getTime();
      if (prevTime !== null && Math.round((t - prevTime) / 86400000) === 1) {
        run++;
      } else {
        run = 1;
      }
      if (run > longestStreak) longestStreak = run;
      prevTime = t;
    }

    // Last 30 days calendar grid
    const recentDays: DailyCalendarCell[] = [];
    for (let offset = -29; offset <= 0; offset++) {
      const dateKey = formatLocalDateKey(addDays(today, offset));
      const stat = byDate.get(dateKey);
      recentDays.push({
        dateKey,
        completed: Boolean(stat),
        sessions: stat?.sessions ?? 0,
        bestWpm: stat?.bestWpm ?? 0,
        avgAccuracy: stat && stat.accCount > 0 ? Math.round(stat.accSum / stat.accCount) : 0
      });
    }

    // Last 14 sessions chronological trend
    const trend: TrainingTrendPoint[] = allSessions
      .slice(0, 14)
      .reverse()
      .map((s) => ({
        dateKey: s.date_key,
        wpm: Number(s.wpm_score),
        accuracy: Math.round(Number(s.chunk_accuracy)),
        type: s.type
      }));

    const recentSessions: TrainingSessionRecord[] = allSessions.slice(0, 12).map((s) => ({
      id: s.id,
      type: s.type,
      bookId: s.book_id,
      bookTitle: s.book_title,
      chapterId: s.chapter_id,
      chapterIndex:
        s.chapter_index !== null && s.chapter_index !== undefined ? Number(s.chapter_index) : null,
      chapterTitle: s.chapter_title,
      dateKey: s.date_key,
      durationSec: Number(s.duration_sec),
      wpmScore: Number(s.wpm_score),
      chunkAccuracy: Number(s.chunk_accuracy),
      phrasesReviewed: Number(s.phrases_reviewed),
      completedAt: s.completed_at
    }));

    const vocabStats = this.vocabService.getStats();

    return {
      todayKey,
      completedToday,
      currentStreak,
      longestStreak,
      totalSessions: allSessions.length,
      avgWpm: wpmCount > 0 ? Math.round(wpmSum / wpmCount) : 0,
      avgChunkAccuracy: accCount > 0 ? Math.round(accSum / accCount) : 0,
      dueVocabCount: vocabStats.dueCount,
      recentDays,
      trend,
      recentSessions
    };
  }
}
