import type { DatabaseSync } from 'node:sqlite';
import type { WordRootsInfo } from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import { isAiReady, type SettingsService } from './settings.service.js';
import { createChatCompletion } from '../lib/ai-client.js';
import { extractJsonObject } from '../lib/chunk-analyzer.js';
import {
  normalizeLookupToken,
  resolveWordCandidateLemmas
} from '../lib/offline-dictionary.js';
import {
  hydrateWordRootMorphemes,
  hydrateWordRootSiblings,
  lookupOfflineWordRoots,
  sortMorphemesByKind,
  type RawWordRootMorpheme,
  type WordRootMorphemeKind
} from '../lib/word-roots.js';

interface WordRootsRow {
  normalized_lemma: string;
  lemma: string;
  morphemes_json: string;
}

const VALID_KINDS = new Set<WordRootMorphemeKind>(['prefix', 'root', 'suffix']);

function sanitizeMorphemeList(raw: unknown): RawWordRootMorpheme[] {
  if (!Array.isArray(raw)) return [];
  const result: RawWordRootMorpheme[] = [];

  for (const item of raw) {
    if (result.length >= 6) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;

    const obj = item as {
      part?: unknown;
      kind?: unknown;
      origin?: unknown;
      meaning?: unknown;
      siblings?: unknown;
      siblingWords?: unknown;
    };

    const rawKind = typeof obj.kind === 'string' ? obj.kind.trim().toLowerCase() : '';
    if (!VALID_KINDS.has(rawKind as WordRootMorphemeKind)) continue;

    const part = typeof obj.part === 'string' ? obj.part.trim().slice(0, 48) : '';
    const meaning = typeof obj.meaning === 'string' ? obj.meaning.trim().slice(0, 160) : '';
    if (!part || !meaning) continue;

    const origin = typeof obj.origin === 'string' ? obj.origin.trim().slice(0, 64) : '';
    const rawSiblings = Array.isArray(obj.siblingWords)
      ? obj.siblingWords
      : Array.isArray(obj.siblings)
        ? obj.siblings
        : [];

    const siblingWords: string[] = [];
    const seen = new Set<string>();
    for (const entry of rawSiblings) {
      if (siblingWords.length >= 6) break;
      if (typeof entry !== 'string') continue;
      const clean = normalizeLookupToken(entry);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      siblingWords.push(clean);
    }

    result.push({
      part,
      kind: rawKind as WordRootMorphemeKind,
      origin,
      meaning,
      siblingWords
    });
  }

  return sortMorphemesByKind(result);
}

interface StoredAiWordRootsPayload {
  morphemes: RawWordRootMorpheme[];
  etymology?: string;
  origins?: string[];
  siblings?: string[];
}

function parseStoredPayload(raw: unknown): StoredAiWordRootsPayload {
  if (Array.isArray(raw)) {
    return { morphemes: sanitizeMorphemeList(raw) };
  }
  if (!raw || typeof raw !== 'object') {
    return { morphemes: [] };
  }
  const obj = raw as {
    morphemes?: unknown;
    etymology?: unknown;
    origins?: unknown;
    siblings?: unknown;
  };
  const morphemes = sanitizeMorphemeList(obj.morphemes);
  const etymology = typeof obj.etymology === 'string' ? obj.etymology.trim().slice(0, 320) : '';
  const origins = Array.isArray(obj.origins)
    ? Array.from(
        new Set(
          obj.origins
            .filter((o): o is string => typeof o === 'string')
            .map((o) => o.trim().slice(0, 48))
            .filter(Boolean)
        )
      ).slice(0, 3)
    : [];
  const siblings = Array.isArray(obj.siblings)
    ? Array.from(
        new Set(
          obj.siblings
            .filter((s): s is string => typeof s === 'string')
            .map((s) => normalizeLookupToken(s))
            .filter(Boolean)
        )
      ).slice(0, 6)
    : [];
  return {
    morphemes,
    ...(etymology ? { etymology } : {}),
    ...(origins.length > 0 ? { origins } : {}),
    ...(siblings.length > 0 ? { siblings } : {})
  };
}

export function lookupCachedOrOfflineWordRoots(
  db: DatabaseSync,
  rawWord: string
): WordRootsInfo | null {
  const offline = lookupOfflineWordRoots(rawWord);
  if (offline) return offline;

  const norm = normalizeLookupToken(rawWord);
  if (!norm) return null;

  const baseCandidates = resolveWordCandidateLemmas(rawWord, { includeDegree: false });
  const degreeCandidates = resolveWordCandidateLemmas(rawWord, { includeDegree: true }).filter(
    (c) => !baseCandidates.includes(c)
  );
  const candidates = [...baseCandidates, ...degreeCandidates];

  const stmt = db.prepare(
    'SELECT normalized_lemma, lemma, morphemes_json FROM word_roots WHERE normalized_lemma = ?'
  );

  for (const candidate of candidates) {
    const row = stmt.get(candidate) as WordRootsRow | undefined;
    if (!row) continue;

    try {
      const stored = parseStoredPayload(JSON.parse(row.morphemes_json) as unknown);
      const morphemes = hydrateWordRootMorphemes(norm, row.lemma, stored.morphemes);
      const siblings = hydrateWordRootSiblings(norm, row.lemma, stored.siblings ?? [], 6);
      if (morphemes.length > 0 || stored.etymology) {
        return {
          word: norm,
          lemma: row.lemma,
          ...(stored.origins && stored.origins.length > 0 ? { origins: stored.origins } : {}),
          ...(stored.etymology ? { etymology: stored.etymology } : {}),
          morphemes,
          ...(siblings.length > 0 ? { siblings } : {}),
          source: 'ai_roots'
        };
      }
    } catch {
      continue;
    }
  }

  return null;
}

const WORD_ROOTS_SYSTEM_PROMPT = `You are an English etymology and morphology specialist.
Decompose the target English word into its meaningful English morphemes (prefix, root, suffix) in reading order and give a concise 1-sentence English etymology origin.
Rules:
- ALL text in the JSON response MUST be in pure English (NO Chinese characters anywhere).
- "lemma": lowercase base English lemma of the target word.
- "origins": array of 1-2 origin language names in English (e.g. ["Latin"], ["Greek"], ["Old English"]).
- "etymology": concise 1-sentence pure English etymology origin (<=200 chars, e.g. "From Late Latin companio ('bread fellow'), from com- ('with') + panis ('bread').").
- "morphemes": ordered array (max 6) where each item has:
  - "part": morpheme form (e.g. "dis-", "cover", "-able")
  - "kind": strictly "prefix", "root", or "suffix"
  - "origin": concise origin language in English (e.g. "Latin", "Greek", "Old English", "Old French")
  - "meaning": concise English core meaning of this morpheme (e.g. "apart, not", "to cover")
  - "siblings": array of 3-6 common lowercase English words sharing this morpheme
- "siblings": array of 3-6 common lowercase English words sharing the same etymological root.
- If the word is an atomic single-morpheme word with no prefix/root/suffix split, return "morphemes": [] and still provide "origins" and "etymology".
Return STRICT JSON ONLY:
{ "lemma": "base word", "origins": ["Latin"], "etymology": "From Latin ...", "morphemes": [{ "part": "dis-", "kind": "prefix", "origin": "Latin", "meaning": "apart, not", "siblings": ["disconnect", "disappear", "dismiss", "disable"] }], "siblings": ["company", "accompany"] }`;

export class WordRootsService {
  private readonly inflightAi = new Map<string, Promise<WordRootsInfo>>();

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly settingsService: SettingsService,
    private readonly fetchImpl?: typeof fetch
  ) {}

  lookupCachedOrOffline(rawWord: string): WordRootsInfo | null {
    return lookupCachedOrOfflineWordRoots(this.dbCtx.db, rawWord);
  }

  async analyzeWithAi(word: string, sentenceContext?: string): Promise<WordRootsInfo> {
    const norm = normalizeLookupToken(word);
    if (!norm) {
      throw new Error('请提供有效的英文单词');
    }

    const cached = this.lookupCachedOrOffline(norm);
    if (cached) {
      return cached;
    }

    const existing = this.inflightAi.get(norm);
    if (existing) {
      return existing;
    }

    const promise = this.runAiAnalysis(norm, sentenceContext).finally(() => {
      this.inflightAi.delete(norm);
    });
    this.inflightAi.set(norm, promise);
    return promise;
  }

  private async runAiAnalysis(norm: string, sentenceContext?: string): Promise<WordRootsInfo> {
    const ai = this.settingsService.getAiRuntimeConfig();
    if (!isAiReady(ai)) {
      throw new Error('尚未配置 AI API Key，请先前往「系统设置」配置模型接口');
    }

    const userPrompt = sentenceContext?.trim()
      ? `Target word: "${norm}"\nSentence context: "${sentenceContext.trim()}"`
      : `Target word: "${norm}"`;

    const completion = await createChatCompletion({
      baseUrl: ai.baseUrl,
      apiKey: ai.apiKey,
      model: ai.fastModel,
      reasoningEffort: ai.fastReasoningEffort,
      messages: [
        { role: 'system', content: WORD_ROOTS_SYSTEM_PROMPT },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.1,
      maxTokens: 1500,
      timeoutMs: ai.timeoutMs,
      responseFormatJson: true,
      fetchImpl: this.fetchImpl
    });

    const parsed = extractJsonObject<{
      lemma?: unknown;
      morphemes?: unknown;
      etymology?: unknown;
      origins?: unknown;
      siblings?: unknown;
    }>(completion.content);
    const lemma =
      (typeof parsed.lemma === 'string' ? normalizeLookupToken(parsed.lemma) : '') || norm;
    const stored = parseStoredPayload(parsed);

    if (stored.morphemes.length > 0 || stored.etymology) {
      const serialized = JSON.stringify(stored);
      const upsertStmt = this.dbCtx.db.prepare(
        `INSERT INTO word_roots (normalized_lemma, lemma, morphemes_json, source, created_at, updated_at)
         VALUES (?, ?, ?, 'ai', datetime('now'), datetime('now'))
         ON CONFLICT(normalized_lemma) DO UPDATE SET
           lemma = excluded.lemma,
           morphemes_json = excluded.morphemes_json,
           source = 'ai',
           updated_at = datetime('now')`
      );
      upsertStmt.run(lemma, lemma, serialized);
      if (
        lemma !== norm &&
        !resolveWordCandidateLemmas(norm, { includeDegree: true }).includes(lemma)
      ) {
        upsertStmt.run(norm, lemma, serialized);
      }
    }

    const morphemes = hydrateWordRootMorphemes(norm, lemma, stored.morphemes);
    const siblings = hydrateWordRootSiblings(norm, lemma, stored.siblings ?? [], 6);
    return {
      word: norm,
      lemma,
      ...(stored.origins && stored.origins.length > 0 ? { origins: stored.origins } : {}),
      ...(stored.etymology ? { etymology: stored.etymology } : {}),
      morphemes,
      ...(siblings.length > 0 ? { siblings } : {}),
      source: 'ai_roots'
    };
  }
}
