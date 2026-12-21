import type { SentenceChunk } from './types.js';
import type { SentenceRecord } from './book-types.js';
import type { WordRootsInfo } from './analysis-types.js';

export type VocabItemKind = 'phrase' | 'chunk' | 'word';

export interface VocabItemRecord {
  id: string;
  text: string;
  lemma: string;
  kind: VocabItemKind;
  meaning: string;
  phonetic: string;
  wordRoots?: WordRootsInfo | null;
  note: string;
  contextSentence: string;
  bookId: string | null;
  bookTitle: string | null;
  chapterId: string | null;
  chapterIndex: number | null;
  chapterTitle: string | null;
  masteryLevel: number;
  srsRepetitions: number;
  srsEase: number;
  srsIntervalDays: number;
  nextReviewAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface VocabStats {
  total: number;
  dueCount: number;
  masteredCount: number;
  phraseCount: number;
  chunkCount: number;
  wordCount: number;
}

export interface VocabListResponse {
  items: VocabItemRecord[];
  stats: VocabStats;
}

export interface BrokenPhraseWarning {
  phrase: string;
  meaning?: string;
  reason: string;
}

export interface ChunkBoundaryDiff {
  /** Token index after which the split occurs */
  splitAfter: number;
  status: 'exact' | 'user_only' | 'ai_only' | 'breaks_phrase';
  brokenPhrase?: string;
}

export interface ChunkCritiqueResponse {
  sentence: SentenceRecord;
  score: number;
  summary: string;
  brokenPhrases: BrokenPhraseWarning[];
  tips: string[];
  diffs: ChunkBoundaryDiff[];
  comparison: {
    exactMatches: number;
    userSplits: number;
    aiSplits: number;
  };
  source: 'ai' | 'local';
}

/**
 * Extracts boundary indices from a contiguous chunk list.
 * Each boundary `i` represents a delimiter placed AFTER token `i` (between `i` and `i+1`).
 */
export function chunksToSplitIndices(chunks: SentenceChunk[] | null | undefined): number[] {
  if (!chunks || chunks.length <= 1) return [];
  return chunks
    .slice(0, -1)
    .map((c) => c.end)
    .filter((idx) => Number.isInteger(idx) && idx >= 0)
    .sort((a, b) => a - b);
}

/**
 * Converts sorted split-after token indices into contiguous SentenceChunk[] covering [0..tokenCount-1].
 */
export function splitIndicesToChunks(tokenCount: number, splitIndices: number[]): SentenceChunk[] {
  if (tokenCount <= 0) return [];
  const uniqueSorted = Array.from(
    new Set(splitIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < tokenCount - 1))
  ).sort((a, b) => a - b);

  const chunks: SentenceChunk[] = [];
  let start = 0;
  for (const splitAfter of uniqueSorted) {
    if (splitAfter >= start) {
      chunks.push({ start, end: splitAfter });
      start = splitAfter + 1;
    }
  }
  if (start < tokenCount) {
    chunks.push({ start, end: tokenCount - 1 });
  }
  return chunks;
}
