import {
  joinTokens,
  type PreprocessMode,
  type SentenceChunk,
  type SentenceGrammar,
  type SentencePhrase
} from '@readbook/shared';
import { createChatCompletion, type ChatMessage } from './ai-client.js';
import { detectLocalPhrasesInTokens } from './local-phrases.js';

export type ActivePreprocessMode = Exclude<PreprocessMode, 'none'>;

export interface SentenceToAnalyze {
  id: string;
  text: string;
  tokens: string[];
}

export interface AnalyzedSentencePayload {
  id: string;
  chunks: SentenceChunk[];
  phrases: SentencePhrase[];
  translation: string | null;
  grammar: SentenceGrammar | null;
}

const LEVEL_RANK: Record<PreprocessMode, number> = {
  none: 0,
  light: 1,
  standard: 2,
  deep: 3
};

export function meetsAnalysisLevel(
  current: PreprocessMode,
  target: ActivePreprocessMode
): boolean {
  return LEVEL_RANK[current] >= LEVEL_RANK[target];
}

const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u;
const LEADING_OPEN_PUNCT = /^[([{"“‘«]+$/;

function normalizeWord(token: string): string {
  return token
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function splitWordsFromText(text: string): string[] {
  return text
    .replace(/’/g, "'")
    .split(/\s+/)
    .map((w) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);
}

/**
 * Strips <think> blocks and markdown code fences, then extracts JSON payload safely.
 */
export function extractJsonObject<T>(raw: string): T {
  let cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error('AI 返回内容不是合法 JSON');
  }
}

interface RawAiChunk {
  start?: number;
  end?: number;
  text?: string;
  role?: string;
  gloss?: string;
}

interface RawAiPhrase {
  start?: number;
  end?: number;
  text?: string;
  lemma?: string;
  type?: string;
  meaning?: string;
  note?: string;
}

interface RawAiSentenceResult {
  id?: string;
  chunks?: RawAiChunk[];
  phrases?: RawAiPhrase[];
  translation?: string;
  grammar?: {
    skeleton?: string;
    points?: string[];
  };
}

/**
 * Aligns AI-proposed semantic chunks onto the exact token array [0..tokens.length-1],
 * guaranteeing contiguous, gap-free, non-overlapping coverage with zero dropped words.
 */
export function alignChunksToTokens(
  tokens: string[],
  rawChunks: RawAiChunk[] | undefined
): SentenceChunk[] {
  if (tokens.length === 0) return [];
  if (!rawChunks || rawChunks.length === 0) {
    return [{ start: 0, end: tokens.length - 1 }];
  }

  const aligned: SentenceChunk[] = [];
  let cursor = 0;

  for (let cIdx = 0; cIdx < rawChunks.length && cursor < tokens.length; cIdx++) {
    const raw = rawChunks[cIdx];
    const isLastRaw = cIdx === rawChunks.length - 1;
    const start = cursor;

    if (isLastRaw) {
      aligned.push({
        start,
        end: tokens.length - 1,
        role: raw.role?.trim() || undefined,
        gloss: raw.gloss?.trim() || undefined
      });
      cursor = tokens.length;
      break;
    }

    const expectedWords = raw.text ? splitWordsFromText(raw.text) : [];
    let end = -1;

    if (expectedWords.length > 0) {
      let matched = 0;
      let scan = cursor;
      while (scan < tokens.length && matched < expectedWords.length) {
        const w = normalizeWord(tokens[scan]);
        if (!w) {
          scan++;
          continue;
        }
        if (w === expectedWords[matched]) {
          matched++;
          end = scan;
          scan++;
        } else if (
          matched === 0 &&
          scan - cursor <= 1 &&
          scan + 1 < tokens.length &&
          normalizeWord(tokens[scan + 1]) === expectedWords[0]
        ) {
          scan++;
        } else {
          // Allow slight morphological/punctuation divergence within short lookahead
          let foundAhead = -1;
          for (let look = scan + 1; look <= Math.min(scan + 2, tokens.length - 1); look++) {
            if (normalizeWord(tokens[look]) === expectedWords[matched]) {
              foundAhead = look;
              break;
            }
          }
          if (foundAhead >= 0) {
            matched++;
            end = foundAhead;
            scan = foundAhead + 1;
          } else {
            break;
          }
        }
      }
      if (matched < Math.ceil(expectedWords.length * 0.6)) {
        end = -1;
      }
    }

    // Fallback to AI's numeric [end] index if text match was inconclusive
    if (
      end < start &&
      typeof raw.end === 'number' &&
      Number.isInteger(raw.end) &&
      raw.end >= start &&
      raw.end < tokens.length
    ) {
      end = raw.end;
    }

    if (end < start) {
      continue;
    }

    // Absorb trailing punctuation (comma, period, closing quote) into current chunk,
    // but leave opening quotes/brackets for the next chunk.
    while (
      end + 1 < tokens.length &&
      PUNCT_ONLY.test(tokens[end + 1]) &&
      !LEADING_OPEN_PUNCT.test(tokens[end + 1])
    ) {
      end++;
    }

    aligned.push({
      start,
      end,
      role: raw.role?.trim() || undefined,
      gloss: raw.gloss?.trim() || undefined
    });
    cursor = end + 1;
  }

  if (aligned.length === 0) {
    return [{ start: 0, end: tokens.length - 1 }];
  }

  // Ensure last chunk covers to final token
  if (aligned[aligned.length - 1].end < tokens.length - 1) {
    aligned[aligned.length - 1].end = tokens.length - 1;
  }

  return aligned;
}

/**
 * Aligns AI-extracted phrases onto exact token index spans and supplements
 * any high-frequency local collocations that do not overlap with AI spans.
 */
export function alignPhrasesToTokens(
  tokens: string[],
  rawPhrases: RawAiPhrase[] | undefined,
  includeLocalSupplement = true
): SentencePhrase[] {
  const normTokens = tokens.map(normalizeWord);
  const candidates: SentencePhrase[] = [];

  for (const raw of rawPhrases ?? []) {
    if (!raw.meaning?.trim()) continue;
    const phraseWords = raw.text ? splitWordsFromText(raw.text) : [];
    let bestStart = -1;
    let bestEnd = -1;

    if (phraseWords.length >= 2) {
      const hintStart = typeof raw.start === 'number' ? raw.start : 0;
      let bestDistance = Number.POSITIVE_INFINITY;

      for (let i = 0; i < tokens.length; i++) {
        if (normTokens[i] !== phraseWords[0]) continue;
        let pIdx = 0;
        let tIdx = i;
        let lastMatched = i;

        while (tIdx < tokens.length && pIdx < phraseWords.length) {
          if (!normTokens[tIdx]) {
            // Skip punctuation between words inside phrase unless it's terminal
            if (/[.?!;]/.test(tokens[tIdx])) break;
            tIdx++;
            continue;
          }
          if (normTokens[tIdx] === phraseWords[pIdx]) {
            lastMatched = tIdx;
            pIdx++;
            tIdx++;
          } else {
            break;
          }
        }

        if (pIdx === phraseWords.length) {
          const dist = Math.abs(i - hintStart);
          if (dist < bestDistance) {
            bestDistance = dist;
            bestStart = i;
            bestEnd = lastMatched;
          }
        }
      }
    } else if (
      typeof raw.start === 'number' &&
      typeof raw.end === 'number' &&
      raw.start >= 0 &&
      raw.end > raw.start &&
      raw.end < tokens.length
    ) {
      bestStart = raw.start;
      bestEnd = raw.end;
    }

    if (bestStart >= 0 && bestEnd > bestStart) {
      const surface = joinTokens(tokens.slice(bestStart, bestEnd + 1));
      candidates.push({
        start: bestStart,
        end: bestEnd,
        text: surface,
        lemma: raw.lemma?.trim() || surface.toLowerCase(),
        type: raw.type?.trim() || '固定词组',
        meaning: raw.meaning.trim(),
        note: raw.note?.trim() || undefined
      });
    }
  }

  // Deduplicate overlapping AI phrases (prefer longer spans)
  candidates.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const accepted: SentencePhrase[] = [];
  const used = new Array<boolean>(tokens.length).fill(false);

  for (const p of candidates) {
    let overlaps = false;
    for (let i = p.start; i <= p.end; i++) {
      if (used[i]) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) {
      for (let i = p.start; i <= p.end; i++) used[i] = true;
      accepted.push(p);
    }
  }

  // Supplement with local high-frequency collocations if they don't collide with AI spans
  if (includeLocalSupplement) {
    const localMatches = detectLocalPhrasesInTokens(tokens);
    for (const lp of localMatches) {
      let overlaps = false;
      for (let i = lp.start; i <= lp.end; i++) {
        if (used[i]) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        for (let i = lp.start; i <= lp.end; i++) used[i] = true;
        accepted.push(lp);
      }
    }
  }

  return accepted.sort((a, b) => a.start - b.start);
}

/**
 * Deterministic clause/phrase fallback chunker used only if an offline fallback is explicitly requested.
 */
export function buildLocalFallbackAnalysis(sentence: SentenceToAnalyze): AnalyzedSentencePayload {
  const tokens = sentence.tokens;
  const phrases = detectLocalPhrasesInTokens(tokens);
  const protectedBoundaries = new Set<number>();
  for (const p of phrases) {
    for (let i = p.start; i < p.end; i++) {
      protectedBoundaries.add(i);
    }
  }

  const SPLIT_BEFORE = new Set([
    'that',
    'which',
    'who',
    'where',
    'when',
    'while',
    'because',
    'although',
    'though',
    'before',
    'after',
    'without',
    'with',
    'during',
    'instead',
    'yet',
    'but',
    'and',
    'so'
  ]);

  const chunks: SentenceChunk[] = [];
  let start = 0;

  for (let i = 0; i < tokens.length - 1; i++) {
    if (protectedBoundaries.has(i)) continue;
    const tok = tokens[i];
    const nextNorm = normalizeWord(tokens[i + 1]);
    const currentLen = i - start + 1;

    const afterComma = (tok === ',' || tok === ';' || tok === ':' || tok === '—') && currentLen >= 2;
    const beforeClause = currentLen >= 3 && SPLIT_BEFORE.has(nextNorm);

    if (afterComma || beforeClause) {
      chunks.push({ start, end: i });
      start = i + 1;
    }
  }

  if (start < tokens.length) {
    chunks.push({ start, end: tokens.length - 1 });
  }

  return {
    id: sentence.id,
    chunks: chunks.length > 0 ? chunks : [{ start: 0, end: Math.max(0, tokens.length - 1) }],
    phrases,
    translation: null,
    grammar: null
  };
}

export function buildBatchAnalysisMessages(
  sentences: SentenceToAnalyze[],
  mode: ActivePreprocessMode
): ChatMessage[] {
  const includeTranslation = mode === 'standard' || mode === 'deep';
  const includeGrammar = mode === 'deep';

  const systemPrompt = [
    'You are an expert English Chunk Reading (意群阅读) linguist for Chinese learners.',
    'Analyze each provided English sentence and return STRICT JSON ONLY (no markdown, no explanation outside JSON).',
    'Core Rules:',
    '1. CHUNKS (意群切分): Split every sentence sequentially into natural semantic chunks (typically 2-6 words each) from start to end without skipping or altering any words. NEVER split inside a multi-word phrase, compound noun (e.g. "meeting group", "working memory"), or phrasal verb (e.g. "move forward", "come up with", "look forward to").',
    '2. Each chunk must include: "text" (exact substring), "role" (brief Chinese syntactic role like 主语/核心动作/时间状语/介词短语/从句), and "gloss" (concise left-to-right Chinese linear meaning 意群顺译).',
    '3. PHRASES (词组优先识别): Extract ALL meaningful multi-word phrases, compound nouns (like "meeting group"), phrasal verbs ("move forward", "point out"), prepositional phrases ("in light of"), and idioms ("at the end of the day") of 2 to 6 words. Do NOT include single isolated words in "phrases". Provide exact "text", "lemma", "type" (复合名词短语/动词短语/介词短语/固定搭配/习语), contextual Chinese "meaning", and concise "note".',
    includeTranslation
      ? '4. TRANSLATION: Provide a natural, fluent Chinese "translation" for each sentence.'
      : '4. Keep output concise (translation is optional in light mode).',
    includeGrammar
      ? '5. GRAMMAR: Provide "grammar": { "skeleton": "简洁主干提取", "points": ["核心语法/搭配亮点1", "亮点2"] }.'
      : '',
    'JSON Output Schema:',
    '{ "sentences": [ { "id": "...", "chunks": [{ "text": "...", "role": "...", "gloss": "..." }], "phrases": [{ "text": "...", "lemma": "...", "type": "...", "meaning": "...", "note": "..." }]' +
      (includeTranslation ? ', "translation": "..."' : '') +
      (includeGrammar ? ', "grammar": { "skeleton": "...", "points": ["..."] }' : '') +
      ' } ] }'
  ]
    .filter(Boolean)
    .join('\n');

  const userPayload = sentences.map((s) => ({
    id: s.id,
    text: s.text
  }));

  return [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: `Analyze these ${sentences.length} sentence(s) in "${mode}" mode:\n${JSON.stringify(userPayload, null, 2)}`
    }
  ];
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isPermanentAuthError = /HTTP 401|HTTP 403|HTTP 400|API Key/i.test(msg);
      if (isPermanentAuthError || attempt === maxRetries) {
        break;
      }
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastError;
}

export async function analyzeSentencesBatchWithAi(params: {
  sentences: SentenceToAnalyze[];
  mode: ActivePreprocessMode;
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}): Promise<Map<string, AnalyzedSentencePayload>> {
  const { sentences, mode } = params;
  if (sentences.length === 0) return new Map();

  const messages = buildBatchAnalysisMessages(sentences, mode);
  const parsed = await withRetry(async () => {
    const completion = await createChatCompletion({
      baseUrl: params.baseUrl,
      apiKey: params.apiKey,
      model: params.model,
      messages,
      temperature: 0.2,
      timeoutMs: params.timeoutMs,
      responseFormatJson: true,
      fetchImpl: params.fetchImpl
    });

    const json = extractJsonObject<{ sentences?: RawAiSentenceResult[] }>(completion.content);
    if (!Array.isArray(json.sentences)) {
      throw new Error('AI 响应缺少 sentences 数组');
    }
    return json.sentences;
  });

  const byId = new Map<string, RawAiSentenceResult>();
  parsed.forEach((item, idx) => {
    const key = item.id || sentences[idx]?.id;
    if (key) byId.set(key, item);
  });

  const results = new Map<string, AnalyzedSentencePayload>();
  for (const sent of sentences) {
    const raw = byId.get(sent.id);
    if (!raw) {
      continue;
    }

    const chunks = alignChunksToTokens(sent.tokens, raw.chunks);
    const phrases = alignPhrasesToTokens(sent.tokens, raw.phrases, true);
    const translation = typeof raw.translation === 'string' && raw.translation.trim()
      ? raw.translation.trim()
      : null;
    const grammar: SentenceGrammar | null =
      raw.grammar && typeof raw.grammar.skeleton === 'string' && raw.grammar.skeleton.trim()
        ? {
            skeleton: raw.grammar.skeleton.trim(),
            points: Array.isArray(raw.grammar.points)
              ? raw.grammar.points.map((p) => String(p).trim()).filter(Boolean)
              : []
          }
        : null;

    results.set(sent.id, {
      id: sent.id,
      chunks,
      phrases,
      translation,
      grammar
    });
  }

  return results;
}

export interface LivePhraseLookupAiResult {
  matchedType: 'phrase' | 'word';
  text: string;
  lemma: string;
  category: string;
  meaning: string;
  note?: string;
  wordMeaning?: string;
}

export async function lookupSpanWithAi(params: {
  sentenceText: string;
  targetText: string;
  preferWordOnly: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}): Promise<LivePhraseLookupAiResult> {
  const systemPrompt = params.preferWordOnly
    ? `You explain a specific English word or selected span in its exact sentence context for a Chinese learner.
Return STRICT JSON ONLY:
{ "matchedType": "word", "text": "...", "lemma": "...", "category": "词性(如 n./v./adj.)", "meaning": "当前语境中文释义", "note": "简明用法说明" }`
    : `You are an English Chunk Reading dictionary for Chinese learners.
Given a sentence and a clicked word or selected span:
- FIRST check if the clicked word belongs to a natural multi-word phrase, compound noun (e.g. "meeting group"), phrasal verb (e.g. "move forward"), or idiom in this sentence.
- If YES, set "matchedType": "phrase" and set "text" to the EXACT multi-word phrase as it appears in the sentence, explain the whole phrase in "meaning", and also provide the single word's brief meaning in "wordMeaning".
- If NO (it truly functions as a standalone word), set "matchedType": "word" and explain it in context.
Return STRICT JSON ONLY:
{ "matchedType": "phrase" | "word", "text": "...", "lemma": "...", "category": "词组类型或词性", "meaning": "语境中文释义", "note": "简明用法提示", "wordMeaning": "（可选）所点单词本义" }`;

  const userPrompt = `Sentence: "${params.sentenceText}"\nClicked/Selected: "${params.targetText}"`;

  return withRetry(async () => {
    const completion = await createChatCompletion({
      baseUrl: params.baseUrl,
      apiKey: params.apiKey,
      model: params.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.2,
      timeoutMs: params.timeoutMs,
      responseFormatJson: true,
      fetchImpl: params.fetchImpl
    });

    const parsed = extractJsonObject<Partial<LivePhraseLookupAiResult>>(completion.content);
    if (!parsed.meaning?.trim()) {
      throw new Error('AI 未返回有效释义');
    }

    return {
      matchedType: parsed.matchedType === 'phrase' ? 'phrase' : 'word',
      text: parsed.text?.trim() || params.targetText,
      lemma: parsed.lemma?.trim() || params.targetText.toLowerCase(),
      category: parsed.category?.trim() || (parsed.matchedType === 'phrase' ? '词组' : '单词'),
      meaning: parsed.meaning.trim(),
      note: parsed.note?.trim() || undefined,
      wordMeaning: parsed.wordMeaning?.trim() || undefined
    };
  });
}
