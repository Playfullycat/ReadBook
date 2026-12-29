import {
  joinTokens,
  type ActivePreprocessMode,
  type AiReasoningEffort,
  type ChapterGlossaryEntry,
  type PreprocessMode,
  type SentenceChunk,
  type SentenceGrammar,
  type SentencePhrase
} from '@readbook/shared';
import { createChatCompletion, type ChatMessage } from './ai-client.js';
import { detectLocalPhrasesInTokens } from './local-phrases.js';
import { lookupOfflineWord, normalizeLookupToken } from './offline-dictionary.js';

export type { ActivePreprocessMode };

export type PhraseSupplementMatcher = (tokens: string[]) => SentencePhrase[];

export const CHUNK_SPLITTING_RULE =
  'Split each sentence sequentially into natural 3-7 word semantic chunks (use 1-2 words only for brief dialogue tags or standalone linkers; avoid choppy fragments) covering EVERY word unchanged. STRICTLY FORBIDDEN to break inside prepositional phrases (keep "in the dark forest" intact, NEVER "in the" + "dark forest"), infinitives (keep "to find out" / "decided to leave" intact), phrasal verbs (keep "move forward" / "turn on" intact), or compound nouns / determiner+noun phrases (keep "the old meeting group" intact).';

export const CHAPTER_GLOSSARY_RULE =
  'Include a chapter-level deduplicated contextual word glossary in top-level "w": ONLY 20-40 high-value single words from this text (CEFR i+1 target words, vivid content words, and ANY polysemous/context-shifted words whose meaning here differs from their most common sense, e.g. "watch" meaning 怀表 instead of 观看, or "run" meaning 经营). SKIP basic unambiguous words (the, a, is, she, good, window, etc.) because an offline dictionary already covers them. Format each item as a compact tuple: [word_or_lemma, pos(n./v./adj./adv.), concise_zh_meaning_in_this_context(<=14字), optional_context_note(<=22字, required for polysemous words)].';

export interface SentenceToAnalyze {
  id: string;
  text: string;
  tokens: string[];
}

export interface AnalyzedSentencePayload {
  id: string;
  chunks: SentenceChunk[];
  phrases: SentencePhrase[];
  aiPhrases?: SentencePhrase[];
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
const LEADING_OPEN_PUNCT = /^[([{“‘«]+$/;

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

function isRawSentenceObject(item: unknown): item is RawAiSentenceResult {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  return (
    'c' in item ||
    'chunks' in item ||
    'p' in item ||
    'phrases' in item ||
    't' in item ||
    'translation' in item ||
    'g' in item ||
    'grammar' in item
  );
}

function collectJsonCandidates(raw: string): string[] {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const candidates: string[] = [];

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(withoutThink)) !== null) {
    if (match[1]?.trim()) {
      candidates.push(match[1].trim());
    }
  }
  candidates.push(withoutThink);

  const firstBrace = withoutThink.indexOf('{');
  const lastBrace = withoutThink.lastIndexOf('}');
  const braceSlice =
    firstBrace >= 0 && lastBrace > firstBrace
      ? withoutThink.slice(firstBrace, lastBrace + 1)
      : null;

  const firstBracket = withoutThink.indexOf('[');
  const lastBracket = withoutThink.lastIndexOf(']');
  const bracketSlice =
    firstBracket >= 0 && lastBracket > firstBracket
      ? withoutThink.slice(firstBracket, lastBracket + 1)
      : null;

  if (braceSlice && bracketSlice) {
    if (firstBracket < firstBrace) {
      candidates.push(bracketSlice, braceSlice);
    } else {
      candidates.push(braceSlice, bracketSlice);
    }
  } else if (braceSlice) {
    candidates.push(braceSlice);
  } else if (bracketSlice) {
    candidates.push(bracketSlice);
  }

  return candidates;
}

type JsonContainerFrame =
  | { type: 'array' }
  | { type: 'object'; phase: 'key' | 'colon' | 'value' | 'comma' };

function skipJsonWhitespace(input: string, index: number): number {
  let i = index;
  while (i < input.length && /\s/.test(input[i])) {
    i += 1;
  }
  return i;
}

function startsJsonValueToken(input: string, index: number): boolean {
  if (index >= input.length) return false;
  const ch = input[index];
  if (
    ch === '"' ||
    ch === '{' ||
    ch === '[' ||
    ch === ']' ||
    ch === '-' ||
    (ch >= '0' && ch <= '9')
  ) {
    return true;
  }
  return /^(?:true|false|null)(?=[\s,}\]])/.test(input.slice(index));
}

function looksLikeObjectKeyAt(input: string, index: number): boolean {
  if (input[index] !== '"') return false;
  let i = index + 1;
  let escaped = false;
  while (i < input.length) {
    const ch = input[i];
    if (escaped) {
      escaped = false;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      i += 1;
      continue;
    }
    if (ch === '\n' || ch === '\r') return false;
    if (ch === '"') {
      return input[skipJsonWhitespace(input, i + 1)] === ':';
    }
    i += 1;
  }
  return false;
}

function isLikelyClosingQuote(
  input: string,
  quoteIndex: number,
  stack: JsonContainerFrame[],
  isKey: boolean
): boolean {
  const nextIdx = skipJsonWhitespace(input, quoteIndex + 1);
  const top = stack[stack.length - 1];

  if (isKey) {
    return input[nextIdx] === ':';
  }
  if (nextIdx >= input.length) {
    return stack.length === 0;
  }

  const next = input[nextIdx];
  if (next === '}') {
    if (top?.type !== 'object') return false;
    const afterClose = skipJsonWhitespace(input, nextIdx + 1);
    return (
      afterClose >= input.length ||
      input[afterClose] === ',' ||
      input[afterClose] === '}' ||
      input[afterClose] === ']'
    );
  }
  if (next === ']') {
    if (top?.type !== 'array') return false;
    const afterClose = skipJsonWhitespace(input, nextIdx + 1);
    return (
      afterClose >= input.length ||
      input[afterClose] === ',' ||
      input[afterClose] === '}' ||
      input[afterClose] === ']'
    );
  }
  if (next === ',') {
    const afterComma = skipJsonWhitespace(input, nextIdx + 1);
    if (top?.type === 'object') {
      return input[afterComma] === '}' || looksLikeObjectKeyAt(input, afterComma);
    }
    if (top?.type === 'array') {
      return startsJsonValueToken(input, afterComma);
    }
  }
  return false;
}

function repairMalformedJson(input: string): string {
  const stack: JsonContainerFrame[] = [];
  let out = '';
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (ch === '"') {
      const top = stack[stack.length - 1];
      const isKey = top?.type === 'object' && top.phase === 'key';
      out += '"';
      i += 1;

      while (i < input.length) {
        const sc = input[i];
        if (sc === '\\') {
          if (i + 1 < input.length) {
            const next = input[i + 1];
            if (next === "'") {
              out += "'";
            } else if (/^["\\/bfnrtu]$/.test(next)) {
              out += sc + next;
            } else {
              out += '\\\\' + next;
            }
            i += 2;
          } else {
            out += '\\\\';
            i += 1;
          }
          continue;
        }
        if (sc === '"') {
          if (isLikelyClosingQuote(input, i, stack, isKey)) {
            out += '"';
            i += 1;
            break;
          }
          out += '\\"';
          i += 1;
          continue;
        }
        if (sc === '\n') {
          out += '\\n';
          i += 1;
          continue;
        }
        if (sc === '\r') {
          i += 1;
          continue;
        }
        if (sc === '\t') {
          out += '\\t';
          i += 1;
          continue;
        }
        if (sc.charCodeAt(0) < 0x20) {
          out += ' ';
          i += 1;
          continue;
        }
        out += sc;
        i += 1;
      }

      if (top?.type === 'object') {
        top.phase = isKey ? 'colon' : 'comma';
      }
      continue;
    }

    if (ch === ',') {
      const next = input[skipJsonWhitespace(input, i + 1)];
      if (next === '}' || next === ']') {
        i += 1;
        continue;
      }
      const top = stack[stack.length - 1];
      if (top?.type === 'object') {
        top.phase = 'key';
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '{') {
      stack.push({ type: 'object', phase: 'key' });
    } else if (ch === '[') {
      stack.push({ type: 'array' });
    } else if (ch === '}' || ch === ']') {
      stack.pop();
      const parent = stack[stack.length - 1];
      if (parent?.type === 'object' && parent.phase === 'value') {
        parent.phase = 'comma';
      }
    } else if (ch === ':') {
      const top = stack[stack.length - 1];
      if (top?.type === 'object') {
        top.phase = 'value';
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function parseJsonCandidate(candidate: string): unknown {
  try {
    return JSON.parse(candidate) as unknown;
  } catch {
    const repaired = repairMalformedJson(candidate);
    if (repaired !== candidate) {
      return JSON.parse(repaired) as unknown;
    }
    throw new Error('AI 返回内容不是合法 JSON 对象');
  }
}

export function extractJsonObject<T>(raw: string): T {
  for (const candidate of collectJsonCandidates(raw)) {
    try {
      const parsed = parseJsonCandidate(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as T;
      }
    } catch {}
  }

  throw new Error('AI 返回内容不是合法 JSON 对象');
}

function extractRawSentenceArray(raw: string): RawAiSentenceResult[] {
  for (const candidate of collectJsonCandidates(raw)) {
    try {
      const parsed = parseJsonCandidate(candidate);
      if (Array.isArray(parsed)) {
        const valid = parsed.filter(isRawSentenceObject);
        if (valid.length > 0) {
          return valid;
        }
        continue;
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as { s?: unknown; sentences?: unknown };
        const list = Array.isArray(obj.s)
          ? obj.s
          : Array.isArray(obj.sentences)
            ? obj.sentences
            : null;
        if (list) {
          const valid = list.filter(isRawSentenceObject);
          if (list.length === 0 || valid.length > 0) {
            return valid;
          }
        }
      }
    } catch {}
  }

  throw new Error('AI 响应缺少 s/sentences 数组或有效的意群分析 JSON');
}

interface RawAiChunk {
  start?: number;
  end?: number;
  text?: string;
  role?: string;
  gloss?: string;
  t?: string;
  r?: string;
  g?: string;
}

interface RawAiPhrase {
  start?: number;
  end?: number;
  text?: string;
  lemma?: string;
  type?: string;
  meaning?: string;
  note?: string;
  t?: string;
  l?: string;
  tp?: string;
  m?: string;
  n?: string;
}

type RawChunkEntry = RawAiChunk | [string, string?, string?] | string;
type RawPhraseEntry = RawAiPhrase | [string, string, string?, string?, string?];

export interface RawAiSentenceResult {
  id?: string | number;
  i?: string | number;
  text?: string;
  chunks?: RawChunkEntry[] | string;
  c?: RawChunkEntry[] | string;
  phrases?: RawPhraseEntry[];
  p?: RawPhraseEntry[];
  translation?: string;
  t?: string;
  grammar?:
    | string
    | {
        skeleton?: string;
        points?: string[];
        sk?: string;
        pts?: string[];
      };
  g?:
    | string
    | {
        skeleton?: string;
        points?: string[];
        sk?: string;
        pts?: string[];
      };
}

export function extractTextFromRawSentence(raw: RawAiSentenceResult): string {
  if (typeof raw.text === 'string' && raw.text.trim().length > 0) {
    return raw.text.replace(/\s+/g, ' ').trim();
  }
  const chunks = normalizeRawChunks(raw.c ?? raw.chunks);
  if (!chunks || chunks.length === 0) return '';
  return chunks
    .map((ch) => (ch.text ?? '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+([,.;:?!])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function alignSingleSentenceAnalysis(
  sentence: SentenceToAnalyze,
  raw: RawAiSentenceResult,
  extraSupplementMatcher?: PhraseSupplementMatcher
): AnalyzedSentencePayload {
  const chunks = alignChunksToTokens(sentence.tokens, normalizeRawChunks(raw.c ?? raw.chunks));
  const aiPhrases = alignPhrasesToTokens(
    sentence.tokens,
    normalizeRawPhrases(raw.p ?? raw.phrases),
    false
  );
  const phrases = mergeSupplementPhrases(sentence.tokens, aiPhrases, extraSupplementMatcher, true);
  const rawTrans = raw.t ?? raw.translation;
  const translation = typeof rawTrans === 'string' && rawTrans.trim() ? rawTrans.trim() : null;
  const rawGrammar = raw.g ?? raw.grammar;
  let grammar: SentenceGrammar | null = null;
  if (typeof rawGrammar === 'string' && rawGrammar.trim()) {
    grammar = { skeleton: rawGrammar.trim(), points: [] };
  } else if (rawGrammar && typeof rawGrammar === 'object') {
    const skeleton = (rawGrammar.sk ?? rawGrammar.skeleton)?.trim() ?? '';
    const rawPoints = rawGrammar.pts ?? rawGrammar.points;
    const points = Array.isArray(rawPoints)
      ? Array.from(
          new Set(
            rawPoints
              .map((p) => String(p).trim())
              .filter((p) => p.length > 0 && p !== skeleton)
          )
        )
      : [];
    if (skeleton || points.length > 0) {
      grammar = {
        skeleton: skeleton || points[0],
        points: skeleton ? points : points.slice(1)
      };
    }
  }

  return {
    id: sentence.id,
    chunks,
    phrases,
    aiPhrases,
    translation,
    grammar
  };
}

export function inferAnalyzedMode(payload: AnalyzedSentencePayload): ActivePreprocessMode {
  if (payload.grammar) return 'deep';
  if (payload.translation) return 'standard';
  return 'light';
}

function normalizeRawChunks(
  entries: RawChunkEntry[] | string | undefined
): RawAiChunk[] | undefined {
  if (typeof entries === 'string') {
    const parts = entries
      .split(/\s*\/\s*/)
      .map((part) => part.trim())
      .filter(Boolean);
    return parts.length > 0 ? parts.map((text) => ({ text })) : undefined;
  }
  if (!Array.isArray(entries)) return undefined;
  return entries.map((entry) => {
    if (typeof entry === 'string') {
      return { text: entry };
    }
    if (Array.isArray(entry)) {
      return {
        text: typeof entry[0] === 'string' ? entry[0] : '',
        gloss: typeof entry[1] === 'string' ? entry[1] : undefined,
        role: typeof entry[2] === 'string' ? entry[2] : undefined
      };
    }
    return {
      start: entry.start,
      end: entry.end,
      text: entry.text ?? entry.t,
      gloss: entry.gloss ?? entry.g,
      role: entry.role ?? entry.r
    };
  });
}

function normalizeRawPhrases(entries: RawPhraseEntry[] | undefined): RawAiPhrase[] | undefined {
  if (!Array.isArray(entries)) return undefined;
  return entries.map((entry) => {
    if (Array.isArray(entry)) {
      return {
        text: typeof entry[0] === 'string' ? entry[0] : '',
        meaning: typeof entry[1] === 'string' ? entry[1] : '',
        type: typeof entry[2] === 'string' ? entry[2] : undefined,
        lemma: typeof entry[3] === 'string' ? entry[3] : undefined,
        note: typeof entry[4] === 'string' ? entry[4] : undefined
      };
    }
    return {
      start: entry.start,
      end: entry.end,
      text: entry.text ?? entry.t,
      meaning: entry.meaning ?? entry.m,
      type: entry.type ?? entry.tp,
      lemma: entry.lemma ?? entry.l,
      note: entry.note ?? entry.n
    };
  });
}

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

    while (
      end + 1 < tokens.length &&
      PUNCT_ONLY.test(tokens[end + 1]) &&
      !LEADING_OPEN_PUNCT.test(tokens[end + 1])
    ) {
      const nextTok = tokens[end + 1];
      if (nextTok === '"' || nextTok === "'") {
        let count = 0;
        for (let i = 0; i <= end; i++) {
          if (tokens[i] === nextTok) count++;
        }
        if (count % 2 === 0) break;
      }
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

  if (aligned[aligned.length - 1].end < tokens.length - 1) {
    aligned[aligned.length - 1].end = tokens.length - 1;
  }

  return aligned;
}

export function alignPhrasesToTokens(
  tokens: string[],
  rawPhrases: RawAiPhrase[] | undefined,
  includeLocalSupplement = true,
  extraSupplementMatcher?: PhraseSupplementMatcher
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
      Number.isInteger(raw.start) &&
      Number.isInteger(raw.end) &&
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

  candidates.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  return mergeSupplementPhrases(tokens, candidates, extraSupplementMatcher, includeLocalSupplement);
}

function mergeSupplementPhrases(
  tokens: string[],
  primaryPhrases: SentencePhrase[],
  extraSupplementMatcher?: PhraseSupplementMatcher,
  includeLocalSupplement = true
): SentencePhrase[] {
  const accepted: SentencePhrase[] = [];
  const used = new Array<boolean>(tokens.length).fill(false);

  const mergeNonOverlapping = (items: SentencePhrase[]) => {
    for (const p of items) {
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
  };

  mergeNonOverlapping(primaryPhrases);

  if (extraSupplementMatcher) {
    mergeNonOverlapping(extraSupplementMatcher(tokens));
  }

  if (includeLocalSupplement) {
    mergeNonOverlapping(detectLocalPhrasesInTokens(tokens));
  }

  return accepted.sort((a, b) => a.start - b.start);
}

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
  let straightDoubleQuotesSeen = 0;

  for (let i = 0; i < tokens.length - 1; i++) {
    const tok = tokens[i];
    if (tok === '"') {
      straightDoubleQuotesSeen += 1;
    }
    if (protectedBoundaries.has(i)) continue;
    const nextTok = tokens[i + 1];
    const nextNorm = normalizeWord(nextTok);
    const currentLen = i - start + 1;

    const afterComma = (tok === ',' || tok === ';' || tok === ':' || tok === '—') && currentLen >= 2;
    const beforeClause = currentLen >= 3 && SPLIT_BEFORE.has(nextNorm);

    if (afterComma || beforeClause) {
      let splitEnd = i;
      if (
        afterComma &&
        splitEnd + 1 < tokens.length - 1 &&
        (/^[)\]}”’»]+$/.test(tokens[splitEnd + 1]) ||
          (tokens[splitEnd + 1] === '"' && straightDoubleQuotesSeen % 2 === 1))
      ) {
        if (tokens[splitEnd + 1] === '"') {
          straightDoubleQuotesSeen += 1;
        }
        splitEnd += 1;
        i = splitEnd;
      }
      chunks.push({ start, end: splitEnd });
      start = splitEnd + 1;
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
  sentences: Array<SentenceToAnalyze & { promptId?: string }>,
  mode: ActivePreprocessMode,
  skipKnownPhrases?: string[]
): ChatMessage[] {
  const includeTranslation = mode === 'standard' || mode === 'deep';
  const includeGrammar = mode === 'deep';

  const schemaFields = [
    '"id":"0"',
    '"c":[["chunk","简短顺译","角色"]]',
    '"p":[["multi-word phrase","简短释义","类型"]]'
  ];
  if (includeTranslation) schemaFields.push('"t":"自然中文译文"');
  if (includeGrammar) {
    schemaFields.push(
      '"g":{"sk":"核心英文主干（简述句型结构）","pts":["拆解要点1：引用英文片段说明修饰/从句/分词关系","拆解要点2：时态/语态/地道搭配亮点"]}'
    );
  }

  const cleanedSkip = (skipKnownPhrases ?? []).map((p) => p.trim()).filter(Boolean);
  const systemPrompt = [
    'English Chunk Reading (意群阅读) analyzer for Chinese learners. Output MINIFIED JSON ONLY (no markdown, no explanation, no reasoning).',
    'Rules:',
    `1. c (chunks): ${CHUNK_SPLITTING_RULE} Format: [exact_text, concise_zh_gloss(<=12字), brief_role(2-5字 like 主干/介词短语/定语从句/状语从句/不定式/分词短语/补语/插入语)].`,
    '2. p (phrases): Extract ONLY genuinely useful 2-5 word collocations/phrasal verbs/idioms/compound nouns (max 4/sentence, skip trivial combos like "in the"/"of a", NO single words). Format: [exact_text, concise_zh_meaning(<=14字), type(复合名词/动词短语/介词短语/固定搭配/习语)]. Empty [] if none.',
    includeTranslation ? '3. t: Natural fluent Chinese sentence translation.' : '3. Omit t to stay fast and concise.',
    includeGrammar
      ? '4. g (deep grammar): {"sk":"extract core English clause skeleton + brief pattern (e.g. He worked as an apprentice（主+谓+介词短语）)","pts":[...]}. Provide 2-4 concrete Chinese points (25-65字 each) quoting exact English segments to explain clause/participle/modifier attachment, tense/voice nuance, and reusable patterns (1-2 points only for very brief simple lines; never repeat sk verbatim).'
      : '',
    `Schema: {"s":[{${schemaFields.join(',')}}]}`,
    cleanedSkip.length > 0
      ? `Known phrases already stored (SKIP in "p" unless their meaning clearly differs in this sentence): ${cleanedSkip.join(', ')}`
      : ''
  ]
    .filter(Boolean)
    .join('\n');

  const userPayload = sentences.map((s, idx) => ({
    id: s.promptId ?? String(idx),
    text: s.text
  }));

  return [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: `Analyze these ${sentences.length} sentence(s) (${mode}):\n${JSON.stringify(userPayload)}`
    }
  ];
}

export function buildSingleSentenceDeepMessages(
  sentence: SentenceToAnalyze & { promptId?: string },
  skipKnownPhrases?: string[]
): ChatMessage[] {
  const cleanedSkip = (skipKnownPhrases ?? []).map((p) => p.trim()).filter(Boolean);
  const systemPrompt = [
    'You are a senior English syntax and Chunk Reading (意群阅读) teacher for Chinese learners.',
    'Perform a thorough, teacher-grade deep breakdown of the single English sentence below. Output VALID JSON ONLY (no markdown, no explanation outside JSON).',
    'Rules:',
    `1. c (chunks): ${CHUNK_SPLITTING_RULE} Format: [exact_text, fluent_zh_gloss(<=14字), brief_role(2-5字 like 主干/介词短语/定语从句/状语从句/不定式/分词短语/补语/插入语)].`,
    '2. p (phrases): Extract useful 2-5 word collocations, phrasal verbs, compound nouns, or idioms (max 5, NO single words). Format: [exact_text, contextual_zh_meaning, type(复合名词/动词短语/介词短语/固定搭配/习语), lemma, brief_usage_note]. Empty [] if none.',
    '3. t: Natural, fluent Chinese translation faithful to tone and nuance.',
    '4. g (detailed syntax & grammar breakdown):',
    '   - "sk": Extract the core English clause skeleton and label its structural backbone in Chinese (e.g. "Lin Hao knelt down and felt underneath the flowerpot（主语 + 并列谓语）").',
    '   - "pts": Provide 2-5 concrete, insightful Chinese analysis points (30-80字 each). Each point MUST cite the exact English segment and clearly explain:',
    '     (a) how clauses, participles, infinitives, or prepositional phrases attach to and modify the main skeleton;',
    '     (b) tense, aspect, passive/active voice, or mood nuance;',
    '     (c) high-value reusable sentence patterns, transitions, or easily confused usages.',
    '     Never repeat "sk" verbatim inside "pts". For a very short dialogue line, 2 concise points suffice.',
    'Schema: {"s":[{"id":"0","c":[["chunk","顺译","角色"]],"p":[["phrase","释义","类型","lemma","用法提示"]],"t":"自然中文译文","g":{"sk":"核心英文主干（结构标注）","pts":["要点1","要点2","要点3"]}}]}',
    cleanedSkip.length > 0
      ? `Known phrases already stored (SKIP in "p" unless their meaning clearly differs in this sentence): ${cleanedSkip.join(', ')}`
      : ''
  ]
    .filter(Boolean)
    .join('\n');

  return [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: `Deep-analyze this sentence:\n${JSON.stringify([{ id: sentence.promptId ?? '0', text: sentence.text }])}`
    }
  ];
}

const GLOSSARY_POS_RE =
  /^(?:vt|vi|adj|adv|prep|conj|pron|art|num|int|aux|modal|det|n|v|a)\.?$/i;

export function normalizeRawGlossary(raw: unknown): ChapterGlossaryEntry[] {
  if (!Array.isArray(raw)) return [];

  const deduped = new Map<string, ChapterGlossaryEntry>();
  for (const entry of raw) {
    let word = '';
    let lemma = '';
    let pos = '';
    let meaning = '';
    let note = '';
    let phonetic = '';

    if (Array.isArray(entry)) {
      word = typeof entry[0] === 'string' ? entry[0].trim() : '';
      const second = typeof entry[1] === 'string' ? entry[1].trim() : '';
      const third = typeof entry[2] === 'string' ? entry[2].trim() : '';
      const fourth = typeof entry[3] === 'string' ? entry[3].trim() : '';
      const fifth = typeof entry[4] === 'string' ? entry[4].trim() : '';

      if (entry.length === 2) {
        meaning = second;
      } else if (second && !GLOSSARY_POS_RE.test(second) && (!third || GLOSSARY_POS_RE.test(third))) {
        meaning = second;
        pos = third;
        note = fourth;
      } else {
        pos = second;
        meaning = third;
        note = fourth;
        lemma = fifth;
      }
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      word = String(obj.word ?? obj.w ?? '').trim();
      lemma = String(obj.lemma ?? obj.l ?? '').trim();
      pos = String(obj.pos ?? obj.p ?? obj.category ?? '').trim();
      meaning = String(obj.meaning ?? obj.m ?? '').trim();
      note = String(obj.note ?? obj.n ?? '').trim();
      phonetic = String(obj.phonetic ?? obj.ph ?? '').trim();
    } else {
      continue;
    }

    if (!word || !meaning || word.length > 48) continue;
    const normWord = normalizeLookupToken(word) || word.toLowerCase();
    const normLemma = normalizeLookupToken(lemma) || normWord;

    const offline = lookupOfflineWord(normLemma) ?? lookupOfflineWord(normWord);
    const resolvedPhonetic = phonetic || offline?.phonetic || undefined;
    const resolvedPos = pos || offline?.pos || '语境词表';

    deduped.set(normWord, {
      word,
      lemma: lemma || offline?.lemma || normWord,
      pos: resolvedPos,
      meaning,
      note: note || undefined,
      phonetic: resolvedPhonetic
    });
  }

  return Array.from(deduped.values());
}

export function extractRawGlossary(rawContent: string): ChapterGlossaryEntry[] {
  for (const candidate of collectJsonCandidates(rawContent)) {
    try {
      const parsed = parseJsonCandidate(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as { w?: unknown; glossary?: unknown; words?: unknown };
        const rawList = obj.w ?? obj.glossary ?? obj.words;
        if (Array.isArray(rawList)) {
          return normalizeRawGlossary(rawList);
        }
      }
    } catch {}
  }
  return [];
}

export function buildWebAiBatchPrompt(
  sentences: Array<SentenceToAnalyze & { promptId?: string }>,
  mode: ActivePreprocessMode,
  skipKnownPhrases?: string[]
): string {
  const [sys, usr] = buildBatchAnalysisMessages(sentences, mode, skipKnownPhrases);
  return [
    sys.content,
    `5. w (chapter contextual glossary): ${CHAPTER_GLOSSARY_RULE}`,
    '',
    usr.content,
    '',
    'IMPORTANT: Keep every sentence "id" unchanged, escape any double quotes inside strings as \\" (or use curly quotes “...” / single quotes), and reply with ONE valid JSON object {"s":[...],"w":[["word","pos","本篇语境释义","可选语境提示"]]} only.'
  ].join('\n');
}

function rawItemMatchesSentenceWords(raw: RawAiSentenceResult, sent: SentenceToAnalyze): boolean {
  const chunks = normalizeRawChunks(raw.c ?? raw.chunks);
  const chunkWords = (chunks ?? []).flatMap((ch) => (ch.text ? splitWordsFromText(ch.text) : []));
  if (chunkWords.length === 0) return true;
  const sentWords = new Set(sent.tokens.map(normalizeWord).filter(Boolean));
  if (sentWords.size === 0) return true;
  let hits = 0;
  for (const w of chunkWords) {
    if (sentWords.has(w)) hits += 1;
  }
  return hits >= Math.ceil(chunkWords.length * 0.6);
}

export function parseBatchAnalysisResponse(
  rawContent: string,
  sentences: Array<SentenceToAnalyze & { promptId?: string }>,
  options?: { allowIndexFallback?: boolean; extraSupplementMatcher?: PhraseSupplementMatcher }
): {
  matched: Map<string, AnalyzedSentencePayload>;
  missing: SentenceToAnalyze[];
} {
  if (sentences.length === 0) {
    return { matched: new Map(), missing: [] };
  }

  const parsed = extractRawSentenceArray(rawContent);
  const allowIndexFallback = options?.allowIndexFallback ?? true;

  const promptIdToSentence = new Map<string, SentenceToAnalyze>();
  const uuidToSentence = new Map<string, SentenceToAnalyze>();
  sentences.forEach((s, idx) => {
    promptIdToSentence.set(s.promptId ?? String(idx), s);
    uuidToSentence.set(s.id, s);
  });

  const trimmedIds = parsed.map((item) => {
    const rawId = item.id ?? item.i;
    return rawId === undefined || rawId === null ? '' : String(rawId).trim();
  });
  const nonEmptyIds = trimmedIds.filter((id) => id.length > 0);
  const allMatchPromptOrUuid =
    nonEmptyIds.length > 0 &&
    nonEmptyIds.every((id) => promptIdToSentence.has(id) || uuidToSentence.has(id));

  const numericIds = nonEmptyIds.filter((id) => /^\d+$/.test(id)).map((id) => Number(id));
  const allNumericUnique =
    numericIds.length === nonEmptyIds.length &&
    numericIds.length > 0 &&
    new Set(numericIds).size === numericIds.length;

  const isUniformOneBased =
    allowIndexFallback &&
    !allMatchPromptOrUuid &&
    allNumericUnique &&
    !numericIds.includes(0) &&
    numericIds.every((n) => n >= 1 && n <= sentences.length);

  const isUniformZeroBased =
    allowIndexFallback &&
    !allMatchPromptOrUuid &&
    allNumericUnique &&
    numericIds.includes(0) &&
    numericIds.every((n) => n >= 0 && n < sentences.length);

  const hasExplicitPromptIds = sentences.some((s) => s.promptId !== undefined);
  const byId = new Map<string, RawAiSentenceResult>();

  parsed.forEach((item, idx) => {
    const strId = trimmedIds[idx];
    let resolvedId: string | undefined;

    if (strId === '') {
      if (allowIndexFallback) {
        const candidate = sentences[idx];
        if (candidate && (!hasExplicitPromptIds || rawItemMatchesSentenceWords(item, candidate))) {
          resolvedId = candidate.id;
        }
      }
    } else if (isUniformOneBased) {
      const candidate = sentences[Number(strId) - 1];
      if (candidate && (!hasExplicitPromptIds || rawItemMatchesSentenceWords(item, candidate))) {
        resolvedId = candidate.id;
      }
    } else if (isUniformZeroBased) {
      const candidate = sentences[Number(strId)];
      if (candidate && (!hasExplicitPromptIds || rawItemMatchesSentenceWords(item, candidate))) {
        resolvedId = candidate.id;
      }
    } else {
      resolvedId = promptIdToSentence.get(strId)?.id ?? uuidToSentence.get(strId)?.id;
      if (!resolvedId && allowIndexFallback && !hasExplicitPromptIds && /^\d+$/.test(strId)) {
        const numericIdx = Number(strId);
        if (numericIdx >= 0 && numericIdx < sentences.length) {
          resolvedId = sentences[numericIdx].id;
        }
      }
    }

    if (resolvedId && !byId.has(resolvedId)) {
      byId.set(resolvedId, item);
    }
  });

  const matched = new Map<string, AnalyzedSentencePayload>();
  const missing: SentenceToAnalyze[] = [];

  for (const sent of sentences) {
    const raw = byId.get(sent.id);
    if (!raw) {
      missing.push(sent);
      continue;
    }

    matched.set(sent.id, alignSingleSentenceAnalysis(sent, raw, options?.extraSupplementMatcher));
  }

  return { matched, missing };
}

export function isPermanentAiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /HTTP 401|HTTP 402|HTTP 403|API Key|invalid_api_key|insufficient_quota|余额不足/i.test(msg);
}

function isBisectableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /超时|AbortError|JSON|缺少 s\/sentences|返回内容为空|长度上限被截断|HTTP 504|HTTP 524/i.test(msg);
}

function isTransientNetworkOrRateError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /HTTP 429|HTTP 408|HTTP 500|HTTP 502|HTTP 503|HTTP 520|HTTP 522|网络请求中断|fetch failed|ECONNRESET|ETIMEDOUT|socket/i.test(
    msg
  );
}

async function withRetry<T>(
  fn: () => Promise<T>,
  options: { maxGeneralRetries: number; maxTransientRetries?: number; signal?: AbortSignal }
): Promise<T> {
  const maxTransient = options.maxTransientRetries ?? 3;
  let generalAttempts = 0;
  let transientAttempts = 0;

  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (options.signal?.aborted || isPermanentAiError(err)) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (isTransientNetworkOrRateError(err)) {
        if (transientAttempts >= maxTransient) {
          throw err;
        }
        transientAttempts += 1;
        const isRateLimit = /HTTP 429|负载|rate/i.test(msg);
        const baseMs = isRateLimit ? 2200 * transientAttempts : 1100 * transientAttempts;
        const jitterMs = Math.floor(Math.random() * 450);
        await new Promise((r) => setTimeout(r, baseMs + jitterMs));
        continue;
      }

      if (generalAttempts >= options.maxGeneralRetries) {
        throw err;
      }
      generalAttempts += 1;
      await new Promise((r) => setTimeout(r, 700 * generalAttempts));
    }
  }
}

function estimateBatchMaxTokens(sentences: SentenceToAnalyze[], mode: ActivePreprocessMode): number {
  // Reasoning/thinking models (e.g. Gemini 2.5/4, DeepSeek-R1) count internal thinking tokens
  // toward max_tokens (often 1,200-2,200 tokens per call). Keep generous headroom so output JSON
  // is never truncated mid-stream; non-thinking models stop naturally at `}`.
  const perSentence = mode === 'deep' ? 1400 : 1100;
  return Math.min(8192, Math.max(4096, sentences.length * perSentence));
}

export async function analyzeSentencesBatchWithAi(params: {
  sentences: SentenceToAnalyze[];
  mode: ActivePreprocessMode;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort?: AiReasoningEffort;
  timeoutMs: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  skipKnownPhrases?: string[];
  extraSupplementMatcher?: PhraseSupplementMatcher;
}): Promise<Map<string, AnalyzedSentencePayload>> {
  const { sentences, mode } = params;
  if (sentences.length === 0) return new Map();

  const messages =
    sentences.length === 1 && mode === 'deep'
      ? buildSingleSentenceDeepMessages(sentences[0], params.skipKnownPhrases)
      : buildBatchAnalysisMessages(sentences, mode, params.skipKnownPhrases);
  const maxTokens = estimateBatchMaxTokens(sentences, mode);

  let parsedBatch: {
    matched: Map<string, AnalyzedSentencePayload>;
    missing: SentenceToAnalyze[];
  };
  try {
    parsedBatch = await withRetry(
      async () => {
        const completion = await createChatCompletion({
          baseUrl: params.baseUrl,
          apiKey: params.apiKey,
          model: params.model,
          reasoningEffort: params.reasoningEffort,
          messages,
          temperature: 0.15,
          maxTokens,
          timeoutMs: params.timeoutMs,
          responseFormatJson: true,
          signal: params.signal,
          fetchImpl: params.fetchImpl
        });

        return parseBatchAnalysisResponse(completion.content, sentences, {
          extraSupplementMatcher: params.extraSupplementMatcher
        });
      },
      {
        maxGeneralRetries: sentences.length > 1 ? 0 : 2,
        maxTransientRetries: 3,
        signal: params.signal
      }
    );
  } catch (err) {
    if (!params.signal?.aborted && sentences.length > 1 && isBisectableError(err)) {
      const mid = Math.ceil(sentences.length / 2);
      const leftMap = await analyzeSentencesBatchWithAi({
        ...params,
        sentences: sentences.slice(0, mid)
      });
      const rightMap = await analyzeSentencesBatchWithAi({
        ...params,
        sentences: sentences.slice(mid)
      });
      const merged = new Map<string, AnalyzedSentencePayload>(leftMap);
      for (const [k, v] of rightMap.entries()) {
        merged.set(k, v);
      }
      return merged;
    }
    throw err;
  }

  const results = new Map<string, AnalyzedSentencePayload>(parsedBatch.matched);
  const { missing } = parsedBatch;

  if (missing.length > 0 && missing.length < sentences.length && !params.signal?.aborted) {
    try {
      const retryMap = await analyzeSentencesBatchWithAi({
        ...params,
        sentences: missing
      });
      for (const [k, v] of retryMap.entries()) {
        results.set(k, v);
      }
    } catch {}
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
  reasoningEffort?: AiReasoningEffort;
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

  return withRetry(
    async () => {
      const completion = await createChatCompletion({
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        model: params.model,
        reasoningEffort: params.reasoningEffort,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.15,
        maxTokens: 2048,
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
    },
    { maxGeneralRetries: 1, maxTransientRetries: 2 }
  );
}
