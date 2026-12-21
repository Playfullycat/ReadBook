import type { CefrLevel } from './types.js';
import type { BookDetail } from './book-types.js';

export type ArticleStyle = 'story' | 'editorial' | 'dialogue' | 'science';

export type NovelGenre =
  | 'mystery'
  | 'scifi'
  | 'workplace'
  | 'fantasy'
  | 'historical'
  | 'slice_of_life';

export interface StoryCharacter {
  name: string;
  role: string;
  traits: string;
}

export interface StoryChapterPlan {
  chapter: number;
  title: string;
  events: string[];
}

export interface StoryVocabTarget {
  word: string;
  meaning: string;
  introduceChapter: number;
  recycleChapters: number[];
}

export interface StoryBible {
  genre: string;
  premise: string;
  setting: string;
  cefrLevel: CefrLevel;
  vocabSize: number;
  targetChapters: number;
  wordsPerChapter: number;
  characters: StoryCharacter[];
  outline: string[];
  chapterPlans?: StoryChapterPlan[];
  vocabSyllabus?: StoryVocabTarget[];
  storySummary: string;
  lastChapterSummary?: string;
  nextPlotHooks: string[];
  targetPhrasesUsed: string[];
}

export interface VocabAssessmentItem {
  id: string;
  word: string;
  cefr: CefrLevel;
  samplePhrase: string;
  meaning: string;
}

export interface VocabAssessmentResult {
  estimatedVocabSize: number;
  recommendedCefr: CefrLevel;
  knownCount: number;
  totalCount: number;
  breakdown: Array<{
    level: CefrLevel;
    known: number;
    total: number;
  }>;
}

export type StudioWebTaskKind = 'article' | 'novel_outline' | 'novel_create' | 'novel_continue';

export interface StudioWebPromptResponse {
  kind: StudioWebTaskKind;
  titleHint: string;
  prompt: string;
  targetReviewPhrases: string[];
  nextChapterNumber?: number;
  chapterNewVocab?: string[];
  chapterRecycleVocab?: string[];
  chapterPlannedEvents?: string[];
  recommendedModelHint?: string;
}

export interface StudioWebImportResponse {
  kind: StudioWebTaskKind;
  book: BookDetail;
  chapterIndex: number;
  usedReviewPhrases: string[];
  ttsPrefetchStarted?: boolean;
  annotationQueued?: boolean;
}
