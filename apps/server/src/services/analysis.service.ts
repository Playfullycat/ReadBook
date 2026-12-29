import crypto from 'node:crypto';
import {
  joinTokens,
  splitIndicesToChunks,
  type ChapterGlossaryEntry,
  type ChapterWebImportInput,
  type ChapterWebImportResponse,
  type ChapterWebPromptInput,
  type ChapterWebPromptResponse,
  type ChunkCritiqueResponse,
  type PhraseLookupInput,
  type PhraseLookupResponse,
  type PreprocessMode,
  type SentenceAnalysisResponse,
  type SentenceChunk,
  type SentenceGrammar,
  type SentencePhrase,
  type SentenceRecord,
  type WebAiPromptPacket,
  type WordRootsInfo
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import {
  loadCumulativeChapterGlossary,
  mergeGlossaryEntries
} from '../db/chapter-glossary.js';
import { isAiReady, type SettingsService } from './settings.service.js';
import {
  PhraseLexiconService,
  type PhraseLexiconSource
} from './phrase-lexicon.service.js';
import { WordRootsService } from './word-roots.service.js';
import {
  alignPhrasesToTokens,
  analyzeSentencesBatchWithAi,
  buildLocalFallbackAnalysis,
  buildWebAiBatchPrompt,
  extractRawGlossary,
  lookupSpanWithAi,
  meetsAnalysisLevel,
  parseBatchAnalysisResponse,
  type ActivePreprocessMode,
  type AnalyzedSentencePayload,
  type PhraseSupplementMatcher,
  type SentenceToAnalyze
} from '../lib/chunk-analyzer.js';
import { enhanceCritiqueWithAi, evaluateChunkSplits } from '../lib/chunk-critique.js';
import { detectLocalPhrasesInTokens } from '../lib/local-phrases.js';
import {
  lookupOfflineWord,
  normalizeLookupToken,
  resolveWordCandidateLemmas
} from '../lib/offline-dictionary.js';

interface SentenceDbRow {
  id: string;
  chapter_id: string;
  paragraph_index: number;
  sentence_index: number;
  text: string;
  tokens_json: string;
  ai_chunks_json: string | null;
  user_chunks_json: string | null;
  active_chunk_source: 'ai' | 'user';
  phrases_json: string | null;
  translation: string | null;
  grammar_json: string | null;
  analyzed_level: PreprocessMode;
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function mapSentenceRow(row: SentenceDbRow): SentenceRecord {
  return {
    id: row.id,
    chapterId: row.chapter_id,
    paragraphIndex: Number(row.paragraph_index),
    sentenceIndex: Number(row.sentence_index),
    text: row.text,
    tokens: safeParseJson<string[]>(row.tokens_json) ?? [],
    aiChunks: safeParseJson<SentenceChunk[]>(row.ai_chunks_json),
    userChunks: safeParseJson<SentenceChunk[]>(row.user_chunks_json),
    activeChunkSource: row.active_chunk_source,
    phrases: safeParseJson<SentencePhrase[]>(row.phrases_json),
    translation: row.translation,
    grammar: safeParseJson<SentenceGrammar>(row.grammar_json),
    analyzedLevel: row.analyzed_level
  };
}

export { isAiReady };

export class AnalysisService {
  private readonly phraseLexiconService: PhraseLexiconService;
  private readonly wordRootsService: WordRootsService;

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly settingsService: SettingsService,
    private readonly fetchImpl?: typeof fetch,
    phraseLexiconService?: PhraseLexiconService,
    wordRootsService?: WordRootsService
  ) {
    this.phraseLexiconService = phraseLexiconService ?? new PhraseLexiconService(dbCtx);
    this.wordRootsService =
      wordRootsService ?? new WordRootsService(dbCtx, settingsService, fetchImpl);
  }

  private resolveWordRootsForLookup(
    lemma: string,
    fallbackText: string,
    aiReady: boolean
  ): { wordRoots: WordRootsInfo | null; canAnalyzeRootsWithAi: boolean } {
    const primary = lemma?.trim() || fallbackText;
    let wordRoots = this.wordRootsService.lookupCachedOrOffline(primary);
    if (!wordRoots && fallbackText && primary !== fallbackText) {
      wordRoots = this.wordRootsService.lookupCachedOrOffline(fallbackText);
    }
    return {
      wordRoots,
      canAnalyzeRootsWithAi: !wordRoots && aiReady
    };
  }

  async analyzeWordRoots(word: string, sentenceContext?: string): Promise<WordRootsInfo> {
    return this.wordRootsService.analyzeWithAi(word, sentenceContext);
  }

  getPhraseLexiconService(): PhraseLexiconService {
    return this.phraseLexiconService;
  }

  getPhraseSupplementMatcher(): PhraseSupplementMatcher {
    return (tokens) => this.phraseLexiconService.detectLexiconPhrasesInTokens(tokens);
  }

  getSentenceRecord(sentenceId: string): SentenceRecord | null {
    const row = this.dbCtx.db
      .prepare('SELECT * FROM sentences WHERE id = ?')
      .get(sentenceId) as unknown as SentenceDbRow | undefined;
    return row ? mapSentenceRow(row) : null;
  }

  saveSentenceAnalysis(
    sentenceId: string,
    payload: AnalyzedSentencePayload,
    mode: ActivePreprocessMode,
    force = false,
    harvestSource: PhraseLexiconSource | null = 'ai'
  ): SentenceRecord | null {
    const existing = this.getSentenceRecord(sentenceId);
    if (!existing) return null;

    const existingOutranks =
      !force &&
      existing.analyzedLevel !== 'none' &&
      !meetsAnalysisLevel(mode, existing.analyzedLevel);

    const nextChunks =
      existingOutranks && existing.aiChunks && existing.aiChunks.length > 0
        ? existing.aiChunks
        : payload.chunks;
    const nextPhrases =
      existingOutranks && existing.phrases && existing.phrases.length > 0
        ? existing.phrases
        : payload.phrases;
    const mergedTranslation = existingOutranks
      ? existing.translation ?? payload.translation
      : payload.translation ?? existing.translation;
    const mergedGrammar = existingOutranks
      ? existing.grammar ?? payload.grammar
      : payload.grammar ?? existing.grammar;
    const nextLevel: PreprocessMode = meetsAnalysisLevel(existing.analyzedLevel, mode)
      ? existing.analyzedLevel
      : mode;

    this.dbCtx.db
      .prepare(
        `UPDATE sentences
         SET ai_chunks_json = ?,
             phrases_json = ?,
             translation = ?,
             grammar_json = ?,
             analyzed_level = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(
        JSON.stringify(nextChunks),
        JSON.stringify(nextPhrases),
        mergedTranslation,
        mergedGrammar ? JSON.stringify(mergedGrammar) : null,
        nextLevel,
        sentenceId
      );

    const phrasesToHarvest = payload.aiPhrases ?? [];
    if (harvestSource && phrasesToHarvest.length > 0) {
      this.phraseLexiconService.harvestPhrases(phrasesToHarvest, harvestSource);
    }

    return this.getSentenceRecord(sentenceId);
  }

  recomputeChapterAndBookStatus(
    chapterId: string,
    options?: { skipBookStatus?: boolean }
  ): {
    bookId: string;
    chapterIndex: number;
    chapterStatus: string;
  } | null {
    const chapter = this.dbCtx.db
      .prepare('SELECT id, book_id, chapter_index FROM chapters WHERE id = ?')
      .get(chapterId) as { id: string; book_id: string; chapter_index: number } | undefined;

    if (!chapter) return null;

    const stats = this.dbCtx.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN analyzed_level != 'none' THEN 1 ELSE 0 END) AS done,
           MAX(CASE analyzed_level
             WHEN 'deep' THEN 3
             WHEN 'standard' THEN 2
             WHEN 'light' THEN 1
             ELSE 0 END) AS max_rank
         FROM sentences
         WHERE chapter_id = ?`
      )
      .get(chapterId) as { total: number; done: number; max_rank: number };

    const total = Number(stats.total);
    const done = Number(stats.done);
    const maxRank = Number(stats.max_rank);
    const levelMap: PreprocessMode[] = ['none', 'light', 'standard', 'deep'];
    const analysisLevel = levelMap[maxRank] ?? 'none';

    const chapterStatus =
      total === 0 || done === 0 ? 'none' : done >= total ? 'done' : 'partial';

    this.dbCtx.db
      .prepare(
        `UPDATE chapters
         SET analysis_status = ?, analysis_level = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(chapterStatus, analysisLevel, chapterId);

    if (!options?.skipBookStatus) {
      const bookStats = this.dbCtx.db
        .prepare(
          `SELECT
             COUNT(*) AS total_ch,
             SUM(CASE WHEN analysis_status = 'done' THEN 1 ELSE 0 END) AS done_ch,
             SUM(CASE WHEN analysis_status IN ('partial', 'done') THEN 1 ELSE 0 END) AS touched_ch
           FROM chapters
           WHERE book_id = ?`
        )
        .get(chapter.book_id) as { total_ch: number; done_ch: number; touched_ch: number };

      const totalCh = Number(bookStats.total_ch);
      const doneCh = Number(bookStats.done_ch);
      const touchedCh = Number(bookStats.touched_ch);
      const bookStatus =
        touchedCh === 0 ? 'none' : doneCh >= totalCh && totalCh > 0 ? 'done' : 'partial';

      this.dbCtx.db
        .prepare(
          `UPDATE books
           SET preprocess_status = ?, updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(bookStatus, chapter.book_id);
    }

    return {
      bookId: chapter.book_id,
      chapterIndex: Number(chapter.chapter_index),
      chapterStatus
    };
  }

  async analyzeSentenceOnDemand(
    sentenceId: string,
    mode: ActivePreprocessMode = 'standard',
    force = false
  ): Promise<SentenceAnalysisResponse> {
    const startedAt = Date.now();
    const sentence = this.getSentenceRecord(sentenceId);
    if (!sentence) {
      throw new Error('句子不存在');
    }

    if (!force && sentence.aiChunks && meetsAnalysisLevel(sentence.analyzedLevel, mode)) {
      return {
        sentence,
        cached: true,
        source: 'sqlite_cache',
        latencyMs: Date.now() - startedAt
      };
    }

    const ai = this.settingsService.getAiRuntimeConfig();
    if (!isAiReady(ai)) {
      throw new Error('尚未配置 AI API Key，请先前往「系统设置」配置模型接口');
    }

    const model = mode === 'deep' ? ai.strongModel : ai.fastModel;
    const reasoningEffort = mode === 'deep' ? ai.strongReasoningEffort : ai.fastReasoningEffort;
    const skipKnownPhrases = this.phraseLexiconService.findKnownPhrasesForSentences([sentence]);
    const batchMap = await analyzeSentencesBatchWithAi({
      sentences: [{ id: sentence.id, text: sentence.text, tokens: sentence.tokens }],
      mode,
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model,
      reasoningEffort,
      timeoutMs: ai.timeoutMs,
      fetchImpl: this.fetchImpl,
      skipKnownPhrases,
      extraSupplementMatcher: this.getPhraseSupplementMatcher()
    });

    const analyzed = batchMap.get(sentence.id);
    if (!analyzed) {
      throw new Error('AI 未返回该句的分析结果，请稍后重试');
    }

    const updated = this.saveSentenceAnalysis(sentence.id, analyzed, mode, force)!;
    this.recomputeChapterAndBookStatus(sentence.chapterId);

    return {
      sentence: updated,
      cached: false,
      source: 'ai',
      latencyMs: Date.now() - startedAt
    };
  }

  private getPhraseCache(normalizedPhrase: string, contextHash: string): PhraseLookupResponse | null {
    const row = this.dbCtx.db
      .prepare(
        'SELECT result_json FROM phrase_cache WHERE normalized_phrase = ? AND context_hash = ?'
      )
      .get(normalizedPhrase, contextHash) as { result_json: string } | undefined;
    if (!row) return null;
    return safeParseJson<PhraseLookupResponse>(row.result_json);
  }

  private setPhraseCache(
    normalizedPhrase: string,
    contextHash: string,
    payload: PhraseLookupResponse
  ): void {
    this.dbCtx.db
      .prepare(
        `INSERT INTO phrase_cache (id, normalized_phrase, context_hash, result_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(normalized_phrase, context_hash) DO UPDATE SET
           result_json = excluded.result_json,
           created_at = datetime('now')`
      )
      .run(crypto.randomUUID(), normalizedPhrase, contextHash, JSON.stringify(payload));
  }

  private getChapterGlossary(chapterId: string): ChapterGlossaryEntry[] {
    const row = this.dbCtx.db
      .prepare('SELECT glossary_json FROM chapters WHERE id = ?')
      .get(chapterId) as { glossary_json: string | null } | undefined;
    if (!row?.glossary_json) return [];
    const parsed = safeParseJson<ChapterGlossaryEntry[]>(row.glossary_json);
    return Array.isArray(parsed) ? parsed : [];
  }

  getEffectiveChapterGlossary(chapterId: string): ChapterGlossaryEntry[] {
    const current = this.dbCtx.db
      .prepare('SELECT book_id, chapter_index FROM chapters WHERE id = ?')
      .get(chapterId) as { book_id: string; chapter_index: number } | undefined;
    if (!current) return [];

    return loadCumulativeChapterGlossary(
      this.dbCtx.db,
      current.book_id,
      Number(current.chapter_index)
    );
  }

  private mergeChapterGlossary(chapterId: string, incoming: ChapterGlossaryEntry[]): number {
    if (incoming.length === 0) return 0;
    const list = mergeGlossaryEntries([this.getChapterGlossary(chapterId), incoming]);
    this.dbCtx.db
      .prepare(`UPDATE chapters SET glossary_json = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(JSON.stringify(list), chapterId);
    return incoming.length;
  }

  private findGlossaryMatch(
    glossary: ChapterGlossaryEntry[],
    token: string
  ): ChapterGlossaryEntry | null {
    if (glossary.length === 0) return null;
    const candidates = resolveWordCandidateLemmas(token);
    if (candidates.length === 0) return null;

    const exact = candidates[0];
    for (const entry of glossary) {
      const w = normalizeLookupToken(entry.word);
      const l = normalizeLookupToken(entry.lemma);
      if (w === exact || l === exact) {
        return entry;
      }
    }

    const lemmaSet = new Set(candidates.slice(1));
    if (lemmaSet.size === 0) return null;

    for (const entry of glossary) {
      const w = normalizeLookupToken(entry.word);
      const l = normalizeLookupToken(entry.lemma);
      if ((w && lemmaSet.has(w)) || (l && lemmaSet.has(l))) {
        return entry;
      }
    }
    return null;
  }

  async lookupPhraseOrWord(input: PhraseLookupInput): Promise<PhraseLookupResponse> {
    const startedAt = Date.now();
    const sentence = this.getSentenceRecord(input.sentenceId);
    if (!sentence) {
      throw new Error('句子不存在');
    }

    const tokens = sentence.tokens;
    if (tokens.length === 0) {
      throw new Error('该句没有可查询的词元');
    }

    const activeChunks =
      sentence.activeChunkSource === 'user' && sentence.userChunks
        ? sentence.userChunks
        : sentence.aiChunks;

    const findChunk = (idx: number): SentenceChunk | null =>
      activeChunks?.find((ch) => idx >= ch.start && idx <= ch.end) ?? null;

    const hasCustomSpan =
      input.spanStart !== undefined &&
      input.spanEnd !== undefined &&
      input.spanEnd >= input.spanStart &&
      input.spanEnd < tokens.length;
    const forceAi = Boolean(input.forceAi);
    const ai = this.settingsService.getAiRuntimeConfig();
    const aiReady = isAiReady(ai);

    if (
      !hasCustomSpan &&
      !input.preferWordOnly &&
      !forceAi &&
      sentence.phrases &&
      sentence.phrases.length > 0
    ) {
      const hit = sentence.phrases.find(
        (p) => input.tokenIndex >= p.start && input.tokenIndex <= p.end
      );
      if (hit) {
        return {
          sentenceId: sentence.id,
          matchedType: 'phrase',
          start: hit.start,
          end: hit.end,
          text: hit.text,
          lemma: hit.lemma,
          category: hit.type,
          meaning: hit.meaning,
          note: hit.note,
          canEnhanceWithAi: false,
          chunk: findChunk(input.tokenIndex),
          phrase: hit,
          sentenceTranslation: sentence.translation,
          sentenceGrammar: sentence.grammar,
          source: 'preprocessed',
          latencyMs: Date.now() - startedAt
        };
      }
    }

    const spanStart = hasCustomSpan ? input.spanStart! : Math.min(input.tokenIndex, tokens.length - 1);
    const spanEnd = hasCustomSpan ? input.spanEnd! : spanStart;
    const targetText = joinTokens(tokens.slice(spanStart, spanEnd + 1));
    const isSingleToken = !hasCustomSpan || spanStart === spanEnd;

    const normalizedKey = `${input.preferWordOnly ? 'w:' : 'p:'}${targetText.toLowerCase().trim()}`;
    const contextHash = crypto
      .createHash('sha256')
      .update(sentence.text)
      .digest('hex')
      .slice(0, 16);

    if (!forceAi) {
      const cached = this.getPhraseCache(normalizedKey, contextHash);
      if (cached) {
        let resolvedStart = cached.start;
        let resolvedEnd = cached.end;
        let resolvedPhrase = cached.phrase;
        let validCacheHit = true;

        if (cached.matchedType === 'word' && isSingleToken) {
          resolvedStart = spanStart;
          resolvedEnd = spanEnd;
        } else if (cached.matchedType === 'phrase') {
          const cachedSpanCovers =
            Number.isInteger(cached.start) &&
            Number.isInteger(cached.end) &&
            cached.start >= 0 &&
            cached.end < tokens.length &&
            spanStart >= cached.start &&
            spanEnd <= cached.end;
          if (!cachedSpanCovers) {
            const realigned = alignPhrasesToTokens(
              tokens,
              [
                {
                  start: spanStart,
                  text: cached.text,
                  lemma: cached.lemma,
                  type: cached.category,
                  meaning: cached.meaning,
                  note: cached.note
                }
              ],
              false
            );
            const matchNearSpan = realigned.find(
              (p) => spanStart >= p.start && spanEnd <= p.end
            );
            if (matchNearSpan) {
              resolvedStart = matchNearSpan.start;
              resolvedEnd = matchNearSpan.end;
              resolvedPhrase = matchNearSpan;
            } else {
              validCacheHit = false;
            }
          }
        }

        if (validCacheHit) {
          const phonetic =
            cached.phonetic ||
            (isSingleToken ? lookupOfflineWord(cached.lemma || targetText)?.phonetic : undefined);
          const rootFields =
            cached.matchedType === 'word'
              ? this.resolveWordRootsForLookup(cached.lemma || targetText, targetText, aiReady)
              : {};
          return {
            ...cached,
            ...rootFields,
            start: resolvedStart,
            end: resolvedEnd,
            phrase: resolvedPhrase,
            phonetic: phonetic || undefined,
            sentenceId: sentence.id,
            canEnhanceWithAi: false,
            chunk: findChunk(spanStart),
            sentenceTranslation: sentence.translation,
            sentenceGrammar: sentence.grammar,
            source: 'phrase_cache',
            latencyMs: Date.now() - startedAt
          };
        }
      }
    }

    if (!hasCustomSpan && !input.preferWordOnly && !forceAi) {
      const lexiconPhrases = this.phraseLexiconService.detectLexiconPhrasesInTokens(tokens);
      const lexiconHit = lexiconPhrases.find(
        (p) => input.tokenIndex >= p.start && input.tokenIndex <= p.end
      );
      if (lexiconHit) {
        return {
          sentenceId: sentence.id,
          matchedType: 'phrase',
          start: lexiconHit.start,
          end: lexiconHit.end,
          text: lexiconHit.text,
          lemma: lexiconHit.lemma,
          category: lexiconHit.type,
          meaning: lexiconHit.meaning,
          note: lexiconHit.note,
          canEnhanceWithAi: aiReady,
          chunk: findChunk(input.tokenIndex),
          phrase: lexiconHit,
          sentenceTranslation: sentence.translation,
          sentenceGrammar: sentence.grammar,
          source: 'phrase_lexicon',
          latencyMs: Date.now() - startedAt
        };
      }

      const localPhrases = detectLocalPhrasesInTokens(tokens);
      const localHit = localPhrases.find(
        (p) => input.tokenIndex >= p.start && input.tokenIndex <= p.end
      );
      if (localHit) {
        return {
          sentenceId: sentence.id,
          matchedType: 'phrase',
          start: localHit.start,
          end: localHit.end,
          text: localHit.text,
          lemma: localHit.lemma,
          category: localHit.type,
          meaning: localHit.meaning,
          note: localHit.note,
          canEnhanceWithAi: aiReady,
          chunk: findChunk(input.tokenIndex),
          phrase: localHit,
          sentenceTranslation: sentence.translation,
          sentenceGrammar: sentence.grammar,
          source: 'local_fallback',
          latencyMs: Date.now() - startedAt
        };
      }
    }

    if (isSingleToken && !forceAi) {
      const glossaryHit = this.findGlossaryMatch(
        this.getEffectiveChapterGlossary(sentence.chapterId),
        targetText
      );
      if (glossaryHit) {
        const offline =
          lookupOfflineWord(glossaryHit.lemma || targetText) ?? lookupOfflineWord(targetText);
        const lemma = glossaryHit.lemma || glossaryHit.word;
        const rootFields = this.resolveWordRootsForLookup(lemma, targetText, aiReady);
        return {
          sentenceId: sentence.id,
          matchedType: 'word',
          start: spanStart,
          end: spanEnd,
          text: targetText,
          lemma,
          phonetic: glossaryHit.phonetic || offline?.phonetic || undefined,
          category: glossaryHit.pos || '语境词表',
          meaning: glossaryHit.meaning,
          note: glossaryHit.note,
          dictionaryMeaning:
            offline && offline.meaning !== glossaryHit.meaning ? offline.meaning : undefined,
          ...rootFields,
          canEnhanceWithAi: aiReady,
          chunk: findChunk(spanStart),
          phrase: null,
          sentenceTranslation: sentence.translation,
          sentenceGrammar: sentence.grammar,
          source: 'chapter_glossary',
          latencyMs: Date.now() - startedAt
        };
      }

      const offlineHit = lookupOfflineWord(targetText);
      if (offlineHit) {
        const rootFields = this.resolveWordRootsForLookup(offlineHit.lemma, targetText, aiReady);
        return {
          sentenceId: sentence.id,
          matchedType: 'word',
          start: spanStart,
          end: spanEnd,
          text: targetText,
          lemma: offlineHit.lemma,
          phonetic: offlineHit.phonetic || undefined,
          category: offlineHit.pos,
          meaning: offlineHit.meaning,
          ...rootFields,
          canEnhanceWithAi: aiReady,
          chunk: findChunk(spanStart),
          phrase: null,
          sentenceTranslation: sentence.translation,
          sentenceGrammar: sentence.grammar,
          source: 'offline_dict',
          latencyMs: Date.now() - startedAt
        };
      }
    }

    if (!aiReady) {
      throw new Error(
        hasCustomSpan
          ? '尚未配置 AI API Key，自定义多词选区解析请前往「系统设置」配置模型接口'
          : '离线词典未收录该词，如需深度语境解析请前往「系统设置」配置 AI API Key'
      );
    }

    const aiRes = await lookupSpanWithAi({
      sentenceText: sentence.text,
      targetText,
      preferWordOnly: input.preferWordOnly && !hasCustomSpan,
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.fastModel,
      reasoningEffort: ai.fastReasoningEffort,
      timeoutMs: ai.timeoutMs,
      fetchImpl: this.fetchImpl
    });

    let matchedStart = spanStart;
    let matchedEnd = spanEnd;
    let matchedPhrase: SentencePhrase | null = null;

    if (aiRes.matchedType === 'phrase' && !input.preferWordOnly) {
      const aligned = alignPhrasesToTokens(
        tokens,
        [
          {
            start: spanStart,
            text: aiRes.text,
            lemma: aiRes.lemma,
            type: aiRes.category,
            meaning: aiRes.meaning,
            note: aiRes.note
          }
        ],
        false
      );
      if (aligned.length > 0) {
        matchedPhrase = aligned[0];
        matchedStart = matchedPhrase.start;
        matchedEnd = matchedPhrase.end;

        const existingPhrases = sentence.phrases ?? [];
        const alreadyCovered = existingPhrases.some(
          (p) => p.start === matchedPhrase!.start && p.end === matchedPhrase!.end
        );
        if (!alreadyCovered) {
          const merged = [...existingPhrases, matchedPhrase].sort((a, b) => a.start - b.start);
          this.dbCtx.db
            .prepare(`UPDATE sentences SET phrases_json = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(JSON.stringify(merged), sentence.id);
        }
        this.phraseLexiconService.harvestPhrases([matchedPhrase], 'ai');
      }
    }

    const aiPhonetic =
      !matchedPhrase && isSingleToken
        ? lookupOfflineWord(aiRes.lemma || targetText)?.phonetic || undefined
        : undefined;

    const matchedType = matchedPhrase
      ? 'phrase'
      : hasCustomSpan && spanEnd > spanStart
        ? 'phrase'
        : 'word';
    const rootFields =
      matchedType === 'word'
        ? this.resolveWordRootsForLookup(aiRes.lemma || targetText, targetText, aiReady)
        : {};

    const response: PhraseLookupResponse = {
      sentenceId: sentence.id,
      matchedType,
      start: matchedStart,
      end: matchedEnd,
      text: matchedPhrase ? matchedPhrase.text : aiRes.text,
      lemma: aiRes.lemma,
      phonetic: aiPhonetic,
      category: aiRes.category,
      meaning: aiRes.meaning,
      note: aiRes.note,
      wordMeaning: aiRes.wordMeaning,
      ...rootFields,
      canEnhanceWithAi: false,
      chunk: findChunk(matchedStart),
      phrase: matchedPhrase,
      sentenceTranslation: sentence.translation,
      sentenceGrammar: sentence.grammar,
      source: 'ai_live',
      latencyMs: Date.now() - startedAt
    };

    this.setPhraseCache(normalizedKey, contextHash, response);
    return response;
  }

  saveUserChunks(sentenceId: string, splitIndices: number[]): SentenceRecord {
    const sentence = this.getSentenceRecord(sentenceId);
    if (!sentence) {
      throw new Error('句子不存在');
    }

    const userChunks = splitIndicesToChunks(sentence.tokens.length, splitIndices);
    this.dbCtx.db
      .prepare(
        `UPDATE sentences
         SET user_chunks_json = ?,
             active_chunk_source = 'user',
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(JSON.stringify(userChunks), sentenceId);

    return this.getSentenceRecord(sentenceId)!;
  }

  switchChunkSource(
    sentenceId: string,
    source: 'ai' | 'user',
    resetUser = false
  ): SentenceRecord {
    const sentence = this.getSentenceRecord(sentenceId);
    if (!sentence) {
      throw new Error('句子不存在');
    }

    if (resetUser) {
      this.dbCtx.db
        .prepare(
          `UPDATE sentences
           SET user_chunks_json = NULL,
               active_chunk_source = 'ai',
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(sentenceId);
    } else {
      const nextSource = source === 'user' && sentence.userChunks ? 'user' : 'ai';
      this.dbCtx.db
        .prepare(
          `UPDATE sentences
           SET active_chunk_source = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(nextSource, sentenceId);
    }

    return this.getSentenceRecord(sentenceId)!;
  }

  async critiqueUserChunks(
    sentenceId: string,
    splitIndices?: number[]
  ): Promise<ChunkCritiqueResponse> {
    let sentence = this.getSentenceRecord(sentenceId);
    if (!sentence) {
      throw new Error('句子不存在');
    }

    if (splitIndices !== undefined) {
      sentence = this.saveUserChunks(sentenceId, splitIndices);
    }

    const userChunks =
      sentence.userChunks ?? [{ start: 0, end: Math.max(0, sentence.tokens.length - 1) }];

    const ai = this.settingsService.getAiRuntimeConfig();
    if (!sentence.aiChunks && isAiReady(ai)) {
      try {
        const res = await this.analyzeSentenceOnDemand(sentenceId, 'light', false);
        sentence = res.sentence;
      } catch {}
    }

    const fallback = buildLocalFallbackAnalysis({
      id: sentence.id,
      text: sentence.text,
      tokens: sentence.tokens
    });
    const aiChunks = sentence.aiChunks ?? fallback.chunks;
    const phrases = sentence.phrases ?? fallback.phrases;

    const localEval = evaluateChunkSplits({
      tokens: sentence.tokens,
      userChunks,
      aiChunks,
      phrases
    });

    if (isAiReady(ai)) {
      try {
        const enhanced = await enhanceCritiqueWithAi({
          sentenceText: sentence.text,
          tokens: sentence.tokens,
          userChunks,
          aiChunks,
          localEval,
          baseUrl: ai.baseUrl,
          apiKey: ai.apiKey,
          model: ai.fastModel,
          reasoningEffort: ai.fastReasoningEffort,
          timeoutMs: ai.timeoutMs,
          fetchImpl: this.fetchImpl
        });

        return {
          sentence,
          score: enhanced.score,
          summary: enhanced.summary,
          brokenPhrases: enhanced.brokenPhrases,
          tips: enhanced.tips,
          diffs: localEval.diffs,
          comparison: localEval.comparison,
          source: 'ai'
        };
      } catch {}
    }

    return {
      sentence,
      score: localEval.score,
      summary: localEval.summary,
      brokenPhrases: localEval.brokenPhrases,
      tips: localEval.tips,
      diffs: localEval.diffs,
      comparison: localEval.comparison,
      source: 'local'
    };
  }

  private loadChapterSentencesForWebAi(
    bookId: string,
    chapterIndex: number
  ): {
    book: { id: string; title: string };
    chapter: { id: string; title: string; chapterIndex: number };
    sentences: Array<
      SentenceToAnalyze & {
        ordinal: number;
        promptId: string;
        analyzedLevel: PreprocessMode;
      }
    >;
  } {
    const book = this.dbCtx.db
      .prepare('SELECT id, title FROM books WHERE id = ?')
      .get(bookId) as { id: string; title: string } | undefined;
    const chapter = this.dbCtx.db
      .prepare(
        'SELECT id, title, chapter_index FROM chapters WHERE book_id = ? AND chapter_index = ?'
      )
      .get(bookId, chapterIndex) as
      | { id: string; title: string; chapter_index: number }
      | undefined;

    if (!book || !chapter) {
      throw new Error('书籍或章节不存在');
    }

    const rows = this.dbCtx.db
      .prepare(
        `SELECT id, text, tokens_json, analyzed_level
         FROM sentences
         WHERE chapter_id = ?
         ORDER BY paragraph_index ASC, sentence_index ASC`
      )
      .all(chapter.id) as Array<{
      id: string;
      text: string;
      tokens_json: string;
      analyzed_level: PreprocessMode;
    }>;

    const sentences = rows.map((row, ordinal) => ({
      id: row.id,
      text: row.text,
      tokens: safeParseJson<string[]>(row.tokens_json) ?? [],
      ordinal,
      promptId: String(ordinal),
      analyzedLevel: row.analyzed_level
    }));

    return {
      book,
      chapter: {
        id: chapter.id,
        title: chapter.title,
        chapterIndex: Number(chapter.chapter_index)
      },
      sentences
    };
  }

  buildChapterWebPrompt(input: ChapterWebPromptInput): ChapterWebPromptResponse {
    const { book, chapter, sentences } = this.loadChapterSentencesForWebAi(
      input.bookId,
      input.chapterIndex
    );
    const onlyPending = input.onlyPending ?? true;
    const targetSentences = onlyPending
      ? sentences.filter((s) => !meetsAnalysisLevel(s.analyzedLevel, input.mode))
      : sentences;

    const packetSize = Math.max(10, Math.min(80, input.packetSize ?? 45));
    const slices: Array<typeof targetSentences> = [];
    for (let i = 0; i < targetSentences.length; i += packetSize) {
      slices.push(targetSentences.slice(i, i + packetSize));
    }

    const packets: WebAiPromptPacket[] = slices.map((slice, packetIndex) => {
      const skipKnownPhrases = this.phraseLexiconService.findKnownPhrasesForSentences(slice);
      return {
        packetIndex,
        packetCount: slices.length,
        sentenceIds: slice.map((s) => s.id),
        sentenceOrdinals: slice.map((s) => s.ordinal),
        sentenceCount: slice.length,
        prompt: buildWebAiBatchPrompt(slice, input.mode, skipKnownPhrases)
      };
    });

    return {
      bookId: book.id,
      bookTitle: book.title,
      chapterId: chapter.id,
      chapterIndex: chapter.chapterIndex,
      chapterTitle: chapter.title,
      mode: input.mode,
      onlyPending,
      totalSentencesInChapter: sentences.length,
      targetSentenceCount: targetSentences.length,
      packets
    };
  }

  importChapterWebResponse(input: ChapterWebImportInput): ChapterWebImportResponse {
    const { book, chapter, sentences } = this.loadChapterSentencesForWebAi(
      input.bookId,
      input.chapterIndex
    );
    if (sentences.length === 0) {
      throw new Error('当前章节没有可导入的句子');
    }

    let targetSentences = sentences;
    if (input.sentenceIds && input.sentenceIds.length > 0) {
      const byId = new Map(sentences.map((s) => [s.id, s]));
      const seen = new Set<string>();
      targetSentences = [];
      for (const id of input.sentenceIds) {
        if (seen.has(id)) continue;
        const found = byId.get(id);
        if (found) {
          seen.add(id);
          targetSentences.push(found);
        }
      }
      if (targetSentences.length === 0) {
        throw new Error('指定的句子不属于当前章节');
      }
    }

    const extraSupplementMatcher = this.getPhraseSupplementMatcher();
    let { matched } = parseBatchAnalysisResponse(input.rawResponse, targetSentences, {
      allowIndexFallback: true,
      extraSupplementMatcher
    });

    if (matched.size === 0 && targetSentences.length < sentences.length) {
      matched = parseBatchAnalysisResponse(input.rawResponse, sentences, {
        allowIndexFallback: false,
        extraSupplementMatcher
      }).matched;
    }

    if (matched.size === 0) {
      throw new Error('粘贴的 JSON 中没有匹配当前章节的句子编号，请核对分包后重试');
    }

    const force = Boolean(input.force);
    const incomingGlossary = extractRawGlossary(input.rawResponse);
    let importedCount = 0;
    let glossaryCount = 0;
    let chapterStatus = 'none';
    const db = this.dbCtx.db;

    db.exec('BEGIN');
    try {
      for (const [sentenceId, payload] of matched.entries()) {
        const saved = this.saveSentenceAnalysis(sentenceId, payload, input.mode, force, 'web_ai');
        if (saved) {
          importedCount += 1;
        }
      }
      if (incomingGlossary.length > 0) {
        glossaryCount = this.mergeChapterGlossary(chapter.id, incomingGlossary);
      }
      const recomputed = this.recomputeChapterAndBookStatus(chapter.id);
      chapterStatus = recomputed?.chapterStatus ?? 'none';
      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) {
        db.exec('ROLLBACK');
      }
      throw err;
    }

    const afterRows = db
      .prepare('SELECT analyzed_level FROM sentences WHERE chapter_id = ?')
      .all(chapter.id) as Array<{ analyzed_level: PreprocessMode }>;
    const remainingPendingInChapter = afterRows.filter(
      (r) => !meetsAnalysisLevel(r.analyzed_level, input.mode)
    ).length;

    return {
      bookId: book.id,
      chapterIndex: chapter.chapterIndex,
      mode: input.mode,
      importedCount,
      requestedCount: targetSentences.length,
      remainingPendingInChapter,
      totalSentencesInChapter: sentences.length,
      chapterStatus,
      glossaryCount
    };
  }
}
