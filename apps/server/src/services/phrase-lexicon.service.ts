import type { DatabaseSync } from 'node:sqlite';
import { joinTokens, type SentencePhrase } from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import { detectLocalPhrasesInTokens } from '../lib/local-phrases.js';
import { resolveWordCandidateLemmas } from '../lib/offline-dictionary.js';

export type PhraseLexiconSource = 'ai' | 'web_ai' | 'studio' | 'user';

export interface HarvestablePhrase {
  text: string;
  lemma?: string;
  type?: string;
  meaning: string;
  note?: string;
}

interface PhraseLexiconRow {
  normalized_lemma: string;
  lemma: string;
  variants_json: string;
  type: string;
  meaning: string;
  note: string;
  hit_count: number;
}

interface CompiledLexiconEntry {
  normalizedLemma: string;
  lemma: string;
  type: string;
  meaning: string;
  note: string;
  hitCount: number;
}

interface CompiledLexiconPattern {
  words: string[];
  wordKeys: Set<string>[];
  entry: CompiledLexiconEntry;
}

const MAX_VARIANTS = 12;

const TRIVIAL_STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'in',
  'on',
  'at',
  'to',
  'of',
  'for',
  'with',
  'and',
  'or',
  'but',
  'is',
  'are',
  'was',
  'were',
  'be',
  'it',
  'he',
  'she',
  'we',
  'they',
  'this',
  'that'
]);

function normalizePhraseToken(token: string): string {
  return token
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function tokenizeNormalizedPhrase(raw: string): string[] {
  return raw
    .replace(/[’‘`]/g, "'")
    .trim()
    .split(/\s+/)
    .map(normalizePhraseToken)
    .filter(Boolean);
}

function isValidPhraseTokens(tokens: string[]): boolean {
  if (tokens.length < 2 || tokens.length > 5) return false;
  if (!tokens.some((t) => /[a-z]/.test(t))) return false;
  if (tokens.some((t) => /[\u4e00-\u9fff]/.test(t))) return false;
  if (tokens.every((t) => TRIVIAL_STOPWORDS.has(t))) return false;
  return true;
}

function buildTokenMatchKeys(normToken: string): Set<string> {
  const keys = new Set<string>();
  if (!normToken) return keys;
  keys.add(normToken);
  if (!TRIVIAL_STOPWORDS.has(normToken)) {
    for (const lemma of resolveWordCandidateLemmas(normToken, { includeDegree: false })) {
      if (lemma && !TRIVIAL_STOPWORDS.has(lemma)) {
        keys.add(lemma);
      }
    }
  }
  return keys;
}

function setsIntersect(a: Set<string>, b: Set<string>): boolean {
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of smaller) {
    if (larger.has(item)) return true;
  }
  return false;
}

function parseVariantsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => (typeof item === 'string' ? tokenizeNormalizedPhrase(item).join(' ') : ''))
      .filter(Boolean);
  } catch {
    return [];
  }
}

export class PhraseLexiconService {
  private loadedForDb: DatabaseSync | null = null;
  private cacheDirty = true;
  private patternsByFirstKey = new Map<string, CompiledLexiconPattern[]>();

  constructor(private readonly dbCtx: DatabaseContext) {}

  private ensureCacheLoaded(): void {
    if (!this.cacheDirty && this.loadedForDb === this.dbCtx.db) {
      return;
    }

    const rows = this.dbCtx.db
      .prepare(
        `SELECT normalized_lemma, lemma, variants_json, type, meaning, note, hit_count
         FROM phrase_lexicon
         ORDER BY hit_count DESC, updated_at DESC`
      )
      .all() as unknown as PhraseLexiconRow[];

    const byFirstKey = new Map<string, CompiledLexiconPattern[]>();

    for (const row of rows) {
      const entry: CompiledLexiconEntry = {
        normalizedLemma: row.normalized_lemma,
        lemma: row.lemma,
        type: row.type,
        meaning: row.meaning,
        note: row.note,
        hitCount: Number(row.hit_count) || 1
      };

      const seenPatterns = new Set<string>();
      const rawForms = [row.normalized_lemma, row.lemma, ...parseVariantsJson(row.variants_json)];

      for (const form of rawForms) {
        const words = tokenizeNormalizedPhrase(form);
        if (!isValidPhraseTokens(words)) continue;
        const patternKey = words.join(' ');
        if (seenPatterns.has(patternKey)) continue;
        seenPatterns.add(patternKey);

        const wordKeys = words.map(buildTokenMatchKeys);
        const compiled: CompiledLexiconPattern = { words, wordKeys, entry };
        for (const key of wordKeys[0]) {
          const bucket = byFirstKey.get(key);
          if (bucket) {
            bucket.push(compiled);
          } else {
            byFirstKey.set(key, [compiled]);
          }
        }
      }
    }

    this.patternsByFirstKey = byFirstKey;
    this.loadedForDb = this.dbCtx.db;
    this.cacheDirty = false;
  }

  harvestPhrases(phrases: HarvestablePhrase[], source: PhraseLexiconSource): number {
    if (!Array.isArray(phrases) || phrases.length === 0) return 0;

    const prepared: Array<{
      normalizedLemma: string;
      lemma: string;
      normalizedText: string;
      type: string;
      meaning: string;
      note: string;
    }> = [];

    for (const phrase of phrases) {
      const meaning = typeof phrase.meaning === 'string' ? phrase.meaning.trim() : '';
      if (!meaning) continue;

      const textTokens = tokenizeNormalizedPhrase(typeof phrase.text === 'string' ? phrase.text : '');
      const rawLemmaTokens =
        typeof phrase.lemma === 'string' && phrase.lemma.trim()
          ? tokenizeNormalizedPhrase(phrase.lemma)
          : [];
      const canonicalTokens = isValidPhraseTokens(rawLemmaTokens)
        ? rawLemmaTokens
        : isValidPhraseTokens(textTokens)
          ? textTokens
          : [];

      if (canonicalTokens.length === 0) continue;

      const normalizedLemma = canonicalTokens.join(' ');
      const normalizedText = isValidPhraseTokens(textTokens)
        ? textTokens.join(' ')
        : normalizedLemma;

      prepared.push({
        normalizedLemma,
        lemma: normalizedLemma,
        normalizedText,
        type: (typeof phrase.type === 'string' ? phrase.type.trim() : '') || '固定搭配',
        meaning,
        note: typeof phrase.note === 'string' ? phrase.note.trim() : ''
      });
    }

    if (prepared.length === 0) return 0;

    const db = this.dbCtx.db;
    const selectExisting = db.prepare(
      'SELECT variants_json FROM phrase_lexicon WHERE normalized_lemma = ?'
    );
    const upsertStmt = db.prepare(
      `INSERT INTO phrase_lexicon (
         normalized_lemma, lemma, variants_json, type, meaning, note, source, hit_count
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT(normalized_lemma) DO UPDATE SET
         lemma = excluded.lemma,
         variants_json = excluded.variants_json,
         type = excluded.type,
         meaning = excluded.meaning,
         note = CASE WHEN excluded.note != '' THEN excluded.note ELSE phrase_lexicon.note END,
         source = excluded.source,
         hit_count = phrase_lexicon.hit_count + 1,
         updated_at = datetime('now')`
    );

    const useTx = !db.isTransaction && prepared.length > 1;
    if (useTx) db.exec('BEGIN');
    try {
      for (const item of prepared) {
        const existing = selectExisting.get(item.normalizedLemma) as
          | { variants_json: string }
          | undefined;
        const variantSet = new Set(parseVariantsJson(existing?.variants_json));
        variantSet.add(item.normalizedText);
        const variants = Array.from(variantSet).slice(0, MAX_VARIANTS);

        upsertStmt.run(
          item.normalizedLemma,
          item.lemma,
          JSON.stringify(variants),
          item.type,
          item.meaning,
          item.note,
          source
        );
      }
      if (useTx) db.exec('COMMIT');
    } catch (err) {
      if (useTx && db.isTransaction) {
        db.exec('ROLLBACK');
      }
      throw err;
    }

    this.cacheDirty = true;
    return prepared.length;
  }

  detectLexiconPhrasesInTokens(tokens: string[]): SentencePhrase[] {
    this.ensureCacheLoaded();
    if (tokens.length < 2 || this.patternsByFirstKey.size === 0) {
      return [];
    }

    const normTokens = tokens.map(normalizePhraseToken);
    const tokenKeys = normTokens.map(buildTokenMatchKeys);

    const candidates: Array<{
      start: number;
      end: number;
      length: number;
      exactCount: number;
      hitCount: number;
      entry: CompiledLexiconEntry;
    }> = [];

    for (let i = 0; i <= tokens.length - 2; i++) {
      if (!normTokens[i]) continue;
      const candidatePatterns = new Set<CompiledLexiconPattern>();
      for (const key of tokenKeys[i]) {
        const bucket = this.patternsByFirstKey.get(key);
        if (!bucket) continue;
        for (const pat of bucket) {
          candidatePatterns.add(pat);
        }
      }

      for (const pat of candidatePatterns) {
        const len = pat.words.length;
        if (i + len > tokens.length) continue;

        let matched = true;
        let exactCount = 0;
        for (let j = 0; j < len; j++) {
          const tok = normTokens[i + j];
          if (!tok) {
            matched = false;
            break;
          }
          if (tok === pat.words[j]) {
            exactCount += 1;
          } else if (!setsIntersect(tokenKeys[i + j], pat.wordKeys[j])) {
            matched = false;
            break;
          }
        }

        if (matched) {
          candidates.push({
            start: i,
            end: i + len - 1,
            length: len,
            exactCount,
            hitCount: pat.entry.hitCount,
            entry: pat.entry
          });
        }
      }
    }

    if (candidates.length === 0) return [];

    candidates.sort(
      (a, b) =>
        b.length - a.length ||
        b.exactCount - a.exactCount ||
        b.hitCount - a.hitCount ||
        a.start - b.start
    );

    const occupied = new Array<boolean>(tokens.length).fill(false);
    const accepted: SentencePhrase[] = [];

    for (const c of candidates) {
      let overlaps = false;
      for (let i = c.start; i <= c.end; i++) {
        if (occupied[i]) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;

      for (let i = c.start; i <= c.end; i++) {
        occupied[i] = true;
      }
      accepted.push({
        start: c.start,
        end: c.end,
        text: joinTokens(tokens.slice(c.start, c.end + 1)),
        lemma: c.entry.lemma,
        type: c.entry.type,
        meaning: c.entry.meaning,
        note: c.entry.note || undefined
      });
    }

    return accepted.sort((a, b) => a.start - b.start);
  }

  detectAllKnownPhrasesInTokens(tokens: string[]): SentencePhrase[] {
    const lexiconMatches = this.detectLexiconPhrasesInTokens(tokens);
    const localMatches = detectLocalPhrasesInTokens(tokens);
    if (lexiconMatches.length === 0) return localMatches;
    if (localMatches.length === 0) return lexiconMatches;

    const occupied = new Array<boolean>(tokens.length).fill(false);
    const combined: SentencePhrase[] = [];
    for (const p of lexiconMatches) {
      for (let i = p.start; i <= p.end; i++) occupied[i] = true;
      combined.push(p);
    }

    for (const lp of localMatches) {
      let overlaps = false;
      for (let i = lp.start; i <= lp.end; i++) {
        if (occupied[i]) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        for (let i = lp.start; i <= lp.end; i++) occupied[i] = true;
        combined.push(lp);
      }
    }

    return combined.sort((a, b) => a.start - b.start);
  }

  findKnownPhrasesForSentences(
    sentences: Array<{ tokens: string[] }>,
    maxItems = 25
  ): string[] {
    if (sentences.length === 0 || maxItems <= 0) return [];

    const counts = new Map<string, { lemma: string; count: number; firstSeen: number }>();
    let order = 0;

    for (const sent of sentences) {
      const matches = this.detectAllKnownPhrasesInTokens(sent.tokens);
      for (const m of matches) {
        const key = m.lemma.trim().toLowerCase();
        if (!key) continue;
        const prev = counts.get(key);
        if (prev) {
          prev.count += 1;
        } else {
          counts.set(key, { lemma: m.lemma.trim(), count: 1, firstSeen: order++ });
        }
      }
    }

    return Array.from(counts.values())
      .sort((a, b) => b.count - a.count || a.firstSeen - b.firstSeen)
      .slice(0, maxItems)
      .map((item) => item.lemma);
  }
}
