import type {
  AnalysisStatus,
  BookSourceType,
  PreprocessMode,
  SentenceChunk,
  SentenceGrammar,
  SentencePhrase
} from './types.js';

export interface BookSummary {
  id: string;
  title: string;
  author: string;
  description: string;
  sourceType: BookSourceType;
  coverUrl: string | null;
  levelTag: string | null;
  preprocessStatus: AnalysisStatus;
  preprocessMode: PreprocessMode;
  totalChapters: number;
  wordCount: number;
  lastChapterIndex: number;
  lastReadAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChapterSummary {
  id: string;
  bookId: string;
  chapterIndex: number;
  title: string;
  wordCount: number;
  analysisStatus: AnalysisStatus;
  analysisLevel: PreprocessMode;
  progressParagraph: number;
  preReadingDone: boolean;
  paragraphCount: number;
  sentenceCount: number;
}

import type { ChapterGlossaryEntry, PreprocessJobSummary } from './analysis-types.js';
import type { StoryBible } from './studio-types.js';

export interface BookDetail extends BookSummary {
  storyBible?: StoryBible | null;
  chapters: ChapterSummary[];
}

export interface SentenceRecord {
  id: string;
  chapterId: string;
  paragraphIndex: number;
  sentenceIndex: number;
  text: string;
  tokens: string[];
  aiChunks: SentenceChunk[] | null;
  userChunks: SentenceChunk[] | null;
  activeChunkSource: 'ai' | 'user';
  phrases: SentencePhrase[] | null;
  translation: string | null;
  grammar: SentenceGrammar | null;
  analyzedLevel: PreprocessMode;
}

export interface ChapterParagraph {
  paragraphIndex: number;
  sentences: SentenceRecord[];
}

export interface ChapterContent {
  book: {
    id: string;
    title: string;
    author: string;
    totalChapters: number;
  };
  chapter: ChapterSummary;
  paragraphs: ChapterParagraph[];
  glossary?: ChapterGlossaryEntry[];
}

export interface ImportBookResult {
  book: BookDetail;
  job?: PreprocessJobSummary | null;
}

const NO_SPACE_BEFORE = /^[,.;:!?%)\]}”’»…]+$/;
const NO_SPACE_AFTER = /^[([{“‘«$£€#]+$/;

/**
 * Determines whether a space should be rendered between two adjacent English tokens.
 */
export function needsSpaceBetweenTokens(prevToken: string, nextToken: string): boolean {
  if (!prevToken || !nextToken) return false;
  if (NO_SPACE_BEFORE.test(nextToken)) return false;
  if (NO_SPACE_AFTER.test(prevToken)) return false;
  if (prevToken === '—' || nextToken === '—') return false;
  if (nextToken.startsWith("'") && nextToken.length > 1) return false;
  return true;
}

/**
 * Reconstructs natural English prose from tokenized words and punctuation.
 */
export function joinTokens(tokens: string[]): string {
  let out = '';
  let inStraightDoubleQuote = false;
  let justOpenedQuote = false;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '"') {
      if (!inStraightDoubleQuote) {
        if (i > 0 && !justOpenedQuote && !NO_SPACE_AFTER.test(tokens[i - 1]) && tokens[i - 1] !== '—') {
          out += ' ';
        }
        out += '"';
        inStraightDoubleQuote = true;
        justOpenedQuote = true;
      } else {
        out += '"';
        inStraightDoubleQuote = false;
        justOpenedQuote = false;
      }
      continue;
    }

    if (i > 0 && !justOpenedQuote && needsSpaceBetweenTokens(tokens[i - 1], token)) {
      out += ' ';
    }
    out += token;
    justOpenedQuote = false;
  }
  return out;
}
