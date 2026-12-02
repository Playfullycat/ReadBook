import type { CefrLevel } from './types.js';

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
  storySummary: string;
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
