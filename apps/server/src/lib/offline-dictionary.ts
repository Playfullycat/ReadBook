import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

export interface OfflineDictEntry {
  word: string;
  phonetic: string;
  meaning: string;
  pos: string;
}

export interface OfflineDictLookupResult {
  word: string;
  lemma: string;
  phonetic: string;
  pos: string;
  meaning: string;
}

interface DictionaryIndex {
  entries: Map<string, OfflineDictEntry>;
  inflectionToLemmas: Map<string, string[]>;
  degreeToLemmas: Map<string, string[]>;
  ownLemma: Map<string, string>;
  ownLemmaIsDegree: Set<string>;
}

const POS_PREFIX_RE = /^(vt|vi|adj|adv|prep|conj|pron|art|num|int|aux|modal|det|n|v|a)\./i;

function extractPrimaryPos(meaning: string): string {
  const match = meaning.trim().match(POS_PREFIX_RE);
  if (!match) return '基础词典';
  const raw = match[1].toLowerCase();
  if (raw === 'a') return 'adj.';
  if (raw === 'vt' || raw === 'vi') return 'v.';
  return `${raw}.`;
}

let cachedIndex: DictionaryIndex | null = null;

function resolveDictAssetPath(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../assets/offline-dict.tsv.gz'),
    path.resolve(process.cwd(), 'apps/server/assets/offline-dict.tsv.gz'),
    path.resolve(process.cwd(), 'assets/offline-dict.tsv.gz')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function addInflectionMapping(map: Map<string, string[]>, form: string, lemma: string): void {
  if (!form || !lemma || form === lemma) return;
  const existing = map.get(form);
  if (!existing) {
    map.set(form, [lemma]);
  } else if (!existing.includes(lemma)) {
    existing.push(lemma);
  }
}

function ensureDictionaryIndex(): DictionaryIndex {
  if (cachedIndex) return cachedIndex;

  const entries = new Map<string, OfflineDictEntry>();
  const inflectionToLemmas = new Map<string, string[]>();
  const degreeToLemmas = new Map<string, string[]>();
  const ownLemma = new Map<string, string>();
  const ownLemmaIsDegree = new Set<string>();
  const nextIndex: DictionaryIndex = {
    entries,
    inflectionToLemmas,
    degreeToLemmas,
    ownLemma,
    ownLemmaIsDegree
  };

  const assetPath = resolveDictAssetPath();
  if (!assetPath) {
    cachedIndex = nextIndex;
    return cachedIndex;
  }

  const rawText = zlib.gunzipSync(fs.readFileSync(assetPath)).toString('utf8');
  let lineStart = 0;

  while (lineStart < rawText.length) {
    let lineEnd = rawText.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = rawText.length;
    const line = rawText.slice(lineStart, lineEnd);
    lineStart = lineEnd + 1;
    if (!line) continue;

    const t1 = line.indexOf('\t');
    if (t1 <= 0) continue;
    const t2 = line.indexOf('\t', t1 + 1);
    if (t2 === -1) continue;
    const t3 = line.indexOf('\t', t2 + 1);

    const word = line.slice(0, t1);
    const phonetic = line.slice(t1 + 1, t2);
    const meaning = t3 === -1 ? line.slice(t2 + 1) : line.slice(t2 + 1, t3);
    const exchange = t3 === -1 ? '' : line.slice(t3 + 1);

    if (!meaning) continue;
    entries.set(word, {
      word,
      phonetic,
      meaning,
      pos: extractPrimaryPos(meaning)
    });

    if (exchange) {
      const parts = exchange.split('/');
      let ownFormFlags = '';
      for (const part of parts) {
        if (part.startsWith('1:')) {
          ownFormFlags = part.slice(2).trim().toLowerCase();
          break;
        }
      }
      const isPureDegreeForm =
        ownFormFlags.length > 0 && /^[rt]+$/.test(ownFormFlags);

      for (const part of parts) {
        const colon = part.indexOf(':');
        if (colon !== 1) continue;
        const code = part[0];
        const value = part.slice(2).trim().toLowerCase();
        if (!value) continue;

        if (code === '0') {
          if (value !== word) {
            ownLemma.set(word, value);
            if (isPureDegreeForm) {
              ownLemmaIsDegree.add(word);
              addInflectionMapping(degreeToLemmas, word, value);
            } else {
              addInflectionMapping(inflectionToLemmas, word, value);
            }
          }
        } else if (code === 'r' || code === 't') {
          addInflectionMapping(degreeToLemmas, value, word);
        } else if (code === 'p' || code === 'd' || code === 'i' || code === '3' || code === 's') {
          addInflectionMapping(inflectionToLemmas, value, word);
        }
      }
    }
  }

  cachedIndex = nextIndex;
  return cachedIndex;
}

export function normalizeLookupToken(raw: string): string {
  let clean = raw
    .trim()
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (clean.endsWith("'s") && clean.length > 3) {
    clean = clean.slice(0, -2);
  }
  return clean;
}

function buildSuffixFallbackCandidates(word: string, includeDegree = true): string[] {
  const out: string[] = [];
  const push = (candidate: string) => {
    if (candidate.length >= 2 && candidate !== word && !out.includes(candidate)) {
      out.push(candidate);
    }
  };

  if (word.endsWith('ies') && word.length > 4) {
    push(`${word.slice(0, -3)}y`);
  }
  if (word.endsWith('es') && word.length > 3) {
    push(word.slice(0, -2));
    push(word.slice(0, -1));
  }
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) {
    push(word.slice(0, -1));
  }
  if (word.endsWith('ied') && word.length > 4) {
    push(`${word.slice(0, -3)}y`);
  }
  if (word.endsWith('ed') && word.length > 3) {
    const stem = word.slice(0, -2);
    push(stem);
    push(`${stem}e`);
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      push(stem.slice(0, -1));
    }
  }
  if (word.endsWith('ing') && word.length > 4) {
    const stem = word.slice(0, -3);
    push(stem);
    push(`${stem}e`);
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      push(stem.slice(0, -1));
    }
  }
  if (includeDegree) {
    if (word.endsWith('ier') && word.length > 4) {
      push(`${word.slice(0, -3)}y`);
    }
    if (word.endsWith('iest') && word.length > 5) {
      push(`${word.slice(0, -4)}y`);
    }
    if (word.endsWith('er') && word.length > 3) {
      const stem = word.slice(0, -2);
      push(stem);
      push(`${stem}e`);
      if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
        push(stem.slice(0, -1));
      }
    }
    if (word.endsWith('est') && word.length > 4) {
      const stem = word.slice(0, -3);
      push(stem);
      push(`${stem}e`);
      if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
        push(stem.slice(0, -1));
      }
    }
  }
  if (word.includes('-')) {
    push(word.replace(/-/g, ''));
  }

  return out;
}

export function resolveWordCandidateLemmas(
  rawWord: string,
  options?: { includeDegree?: boolean }
): string[] {
  const norm = normalizeLookupToken(rawWord);
  if (!norm) return [];
  const includeDegree = options?.includeDegree ?? true;

  const index = ensureDictionaryIndex();
  const candidates: string[] = [norm];
  const add = (candidate: string) => {
    if (candidate && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  };

  const own = index.ownLemma.get(norm);
  if (own && (includeDegree || !index.ownLemmaIsDegree.has(norm))) {
    add(own);
  }

  const mapped = index.inflectionToLemmas.get(norm);
  if (mapped) {
    for (const lemma of mapped) add(lemma);
  }

  if (includeDegree) {
    const degreeMapped = index.degreeToLemmas.get(norm);
    if (degreeMapped) {
      for (const lemma of degreeMapped) add(lemma);
    }
  }

  for (const fallback of buildSuffixFallbackCandidates(norm, includeDegree)) {
    add(fallback);
  }

  return candidates;
}

export function lookupOfflineWord(rawWord: string): OfflineDictLookupResult | null {
  const norm = normalizeLookupToken(rawWord);
  if (!norm) return null;

  const index = ensureDictionaryIndex();
  const direct = index.entries.get(norm);
  if (direct) {
    const lemma = index.ownLemma.get(norm) ?? direct.word;
    const baseEntry = lemma !== direct.word ? index.entries.get(lemma) : undefined;
    return {
      word: direct.word,
      lemma,
      phonetic: direct.phonetic || baseEntry?.phonetic || '',
      pos: direct.pos,
      meaning: direct.meaning
    };
  }

  const mappedLists = [
    index.inflectionToLemmas.get(norm),
    index.degreeToLemmas.get(norm)
  ];
  for (const mapped of mappedLists) {
    if (!mapped) continue;
    for (const lemma of mapped) {
      const entry = index.entries.get(lemma);
      if (entry) {
        return {
          word: norm,
          lemma: entry.word,
          phonetic: entry.phonetic,
          pos: entry.pos,
          meaning: entry.meaning
        };
      }
    }
  }

  for (const candidate of buildSuffixFallbackCandidates(norm)) {
    const entry = index.entries.get(candidate);
    if (entry) {
      return {
        word: norm,
        lemma: entry.word,
        phonetic: entry.phonetic,
        pos: entry.pos,
        meaning: entry.meaning
      };
    }
  }

  return null;
}

export function getOfflineDictionaryStats(): {
  loaded: boolean;
  entryCount: number;
  inflectionCount: number;
} {
  const index = ensureDictionaryIndex();
  return {
    loaded: index.entries.size > 0,
    entryCount: index.entries.size,
    inflectionCount: index.inflectionToLemmas.size
  };
}
