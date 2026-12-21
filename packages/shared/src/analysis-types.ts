import type {
  PreprocessMode,
  SentenceChunk,
  SentenceGrammar,
  SentencePhrase
} from './types.js';
import type { SentenceRecord } from './book-types.js';

export type ActivePreprocessMode = Exclude<PreprocessMode, 'none'>;

export type PreprocessScope = 'all' | 'first_n' | 'chapters';

export type PreprocessJobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface PreprocessJobSummary {
  id: string;
  bookId: string;
  bookTitle?: string;
  targetChapters: number[];
  mode: Exclude<PreprocessMode, 'none'>;
  status: PreprocessJobStatus;
  processedUnits: number;
  totalUnits: number;
  progressPct: number;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PreprocessSseEvent {
  type: 'snapshot' | 'job_updated' | 'chapter_updated';
  job?: PreprocessJobSummary;
  jobs?: PreprocessJobSummary[];
  bookId?: string;
  chapterIndex?: number;
  analysisStatus?: string;
}

export interface SentenceAnalysisResponse {
  sentence: SentenceRecord;
  cached: boolean;
  source: 'sqlite_cache' | 'ai' | 'local_fallback';
  latencyMs: number;
}

export interface WordRootSibling {
  word: string;
  phonetic?: string;
  meaning: string;
}

export interface WordRootMorpheme {
  part: string;
  kind: 'prefix' | 'root' | 'suffix';
  origin: string;
  meaning: string;
  siblings?: WordRootSibling[];
}

export interface WordRootsInfo {
  word: string;
  lemma: string;
  origins?: string[];
  etymology?: string;
  morphemes: WordRootMorpheme[];
  siblings?: WordRootSibling[];
  source: 'offline_roots' | 'ai_roots';
}

export interface ChapterGlossaryEntry {
  word: string;
  lemma: string;
  pos: string;
  meaning: string;
  note?: string;
  phonetic?: string;
}

export interface PhraseLookupResponse {
  sentenceId: string;
  matchedType: 'phrase' | 'chunk' | 'word';
  start: number;
  end: number;
  text: string;
  lemma: string;
  phonetic?: string;
  category: string;
  meaning: string;
  note?: string;
  wordMeaning?: string;
  dictionaryMeaning?: string;
  wordRoots?: WordRootsInfo | null;
  canAnalyzeRootsWithAi?: boolean;
  canEnhanceWithAi?: boolean;
  chunk?: SentenceChunk | null;
  phrase?: SentencePhrase | null;
  sentenceTranslation?: string | null;
  sentenceGrammar?: SentenceGrammar | null;
  source:
    | 'preprocessed'
    | 'chapter_glossary'
    | 'phrase_cache'
    | 'phrase_lexicon'
    | 'offline_dict'
    | 'ai_live'
    | 'local_fallback';
  latencyMs: number;
}

export interface WebAiPromptPacket {
  packetIndex: number;
  packetCount: number;
  sentenceIds: string[];
  sentenceOrdinals: number[];
  sentenceCount: number;
  prompt: string;
}

export interface ChapterWebPromptResponse {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterIndex: number;
  chapterTitle: string;
  mode: ActivePreprocessMode;
  onlyPending: boolean;
  totalSentencesInChapter: number;
  targetSentenceCount: number;
  packets: WebAiPromptPacket[];
}

export interface ChapterWebImportResponse {
  bookId: string;
  chapterIndex: number;
  mode: ActivePreprocessMode;
  importedCount: number;
  requestedCount: number;
  remainingPendingInChapter: number;
  totalSentencesInChapter: number;
  chapterStatus: string;
  glossaryCount?: number;
}
