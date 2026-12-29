import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import type { WordRootMorpheme, WordRootSibling, WordRootsInfo } from '@readbook/shared';
import {
  lookupOfflineWord,
  normalizeLookupToken,
  resolveWordCandidateLemmas
} from './offline-dictionary.js';

export type WordRootMorphemeKind = 'prefix' | 'root' | 'suffix';

export interface RawWordRootMorpheme {
  part: string;
  kind: WordRootMorphemeKind;
  origin: string;
  meaning: string;
  siblingWords?: string[];
}

type PackedMorphemeTuple = [string, number, number, string];

interface PackedWordEntry {
  m?: number[];
  e?: string;
  o?: number[];
  s?: string[];
}

interface RawWordRootsAssetV2 {
  v: 2;
  origins: string[];
  morphemes: PackedMorphemeTuple[];
  words: Record<string, PackedWordEntry>;
}

interface WordRootsIndex {
  origins: string[];
  morphemes: PackedMorphemeTuple[];
  words: Map<string, PackedWordEntry>;
}

const KIND_ORDER: Record<WordRootMorphemeKind, number> = {
  prefix: 0,
  root: 1,
  suffix: 2
};

const NUM_TO_KIND: WordRootMorphemeKind[] = ['prefix', 'root', 'suffix'];

let cachedIndex: WordRootsIndex | null = null;

function resolveWordRootsAssetPath(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../assets/word-roots.json.gz'),
    path.resolve(process.cwd(), 'apps/server/assets/word-roots.json.gz'),
    path.resolve(process.cwd(), 'assets/word-roots.json.gz')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function ensureWordRootsIndex(): WordRootsIndex {
  if (cachedIndex) return cachedIndex;

  const words = new Map<string, PackedWordEntry>();
  const assetPath = resolveWordRootsAssetPath();
  if (!assetPath) {
    cachedIndex = { origins: [], morphemes: [], words };
    return cachedIndex;
  }

  const rawJson = zlib.gunzipSync(fs.readFileSync(assetPath)).toString('utf8');
  const parsed = JSON.parse(rawJson) as RawWordRootsAssetV2;

  const origins = Array.isArray(parsed.origins) ? parsed.origins : [];
  const morphemes = Array.isArray(parsed.morphemes) ? parsed.morphemes : [];

  if (parsed.words && typeof parsed.words === 'object') {
    for (const [word, entry] of Object.entries(parsed.words)) {
      if (!entry || typeof entry !== 'object') continue;
      const key = word.trim().toLowerCase();
      if (key) {
        words.set(key, entry);
      }
    }
  }

  cachedIndex = { origins, morphemes, words };
  return cachedIndex;
}

export function sortMorphemesByKind<T extends { kind: WordRootMorphemeKind }>(items: T[]): T[] {
  return [...items].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

function buildExcludedSet(rawWord: string, lemma: string): Set<string> {
  return new Set(
    [
      rawWord.trim().toLowerCase(),
      lemma.trim().toLowerCase(),
      normalizeLookupToken(rawWord),
      normalizeLookupToken(lemma)
    ].filter(Boolean)
  );
}

export function hydrateWordRootSiblings(
  rawWord: string,
  lemma: string,
  candidates: string[],
  limit = 6
): WordRootSibling[] {
  const excluded = buildExcludedSet(rawWord, lemma);
  const siblings: WordRootSibling[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (siblings.length >= limit) break;
    const clean = candidate.trim().toLowerCase();
    const norm = normalizeLookupToken(clean);
    if (!clean || !norm) continue;
    if (excluded.has(clean) || excluded.has(norm) || seen.has(norm)) continue;

    const dict = lookupOfflineWord(clean);
    if (!dict) continue;

    seen.add(norm);
    siblings.push({
      word: clean,
      ...(dict.phonetic ? { phonetic: dict.phonetic } : {}),
      meaning: dict.meaning
    });
  }

  return siblings;
}

export function hydrateWordRootMorphemes(
  rawWord: string,
  lemma: string,
  morphemes: RawWordRootMorpheme[]
): WordRootMorpheme[] {
  const hydrated: WordRootMorpheme[] = [];

  for (const m of morphemes) {
    const part = m.part.trim();
    const meaning = m.meaning.trim();
    if (!part || !meaning) continue;

    const siblings = hydrateWordRootSiblings(rawWord, lemma, m.siblingWords ?? [], 5);

    hydrated.push({
      part,
      kind: m.kind,
      origin: m.origin.trim(),
      meaning,
      ...(siblings.length > 0 ? { siblings } : {})
    });
  }

  return hydrated;
}

export function lookupOfflineWordRoots(rawWord: string): WordRootsInfo | null {
  const norm = normalizeLookupToken(rawWord);
  if (!norm) return null;

  const index = ensureWordRootsIndex();
  if (index.words.size === 0) return null;

  const baseCandidates = resolveWordCandidateLemmas(rawWord, { includeDegree: false });
  const degreeCandidates = resolveWordCandidateLemmas(rawWord, { includeDegree: true }).filter(
    (c) => !baseCandidates.includes(c)
  );
  const candidates = [...baseCandidates, ...degreeCandidates];

  let matchedKey: string | null = null;
  let matchedEntry: PackedWordEntry | undefined;
  for (const candidate of candidates) {
    const entry = index.words.get(candidate);
    if (entry) {
      matchedKey = candidate;
      matchedEntry = entry;
      break;
    }
  }

  if (!matchedKey || !matchedEntry) return null;

  const rawMorphemes: WordRootMorpheme[] = [];
  for (const id of matchedEntry.m ?? []) {
    const tuple = index.morphemes[id];
    if (!tuple) continue;
    const [part, kindIdx, originIdx, meaning] = tuple;
    const kind = NUM_TO_KIND[kindIdx] ?? 'root';
    const origin = originIdx >= 0 ? index.origins[originIdx] ?? '' : '';
    if (!part || !meaning) continue;
    rawMorphemes.push({ part, kind, origin, meaning });
  }

  const morphemes = sortMorphemesByKind(rawMorphemes);
  const etymology = typeof matchedEntry.e === 'string' && matchedEntry.e.trim() ? matchedEntry.e.trim() : undefined;

  if (morphemes.length === 0 && !etymology) {
    return null;
  }

  const originList = Array.from(
    new Set(
      (matchedEntry.o ?? [])
        .map((idx) => index.origins[idx] ?? '')
        .filter(Boolean)
    )
  );
  const siblings = hydrateWordRootSiblings(norm, matchedKey, matchedEntry.s ?? [], 6);

  return {
    word: norm,
    lemma: matchedKey,
    ...(originList.length > 0 ? { origins: originList } : {}),
    ...(etymology ? { etymology } : {}),
    morphemes,
    ...(siblings.length > 0 ? { siblings } : {}),
    source: 'offline_roots'
  };
}
