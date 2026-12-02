import type { SentenceChunk, SentencePhrase } from './types.js';

export type TrainingSessionType = 'pre_reading' | 'daily';

export interface TrainingPhraseCard {
  id: string;
  vocabId?: string;
  text: string;
  lemma: string;
  type: string;
  meaning: string;
  note?: string;
  contextSentence: string;
  source: 'chapter' | 'vocab_srs' | 'curated' | 'ai';
}

export interface TrainingSlashItem {
  id: string;
  sentenceId?: string;
  text: string;
  tokens: string[];
  aiChunks: SentenceChunk[];
  phrases: SentencePhrase[];
  translation?: string | null;
}

export interface TrainingPacerChunk {
  text: string;
  gloss?: string;
  wordCount: number;
  sentenceEnd: boolean;
  paragraphEnd: boolean;
}

export interface WorkoutPlan {
  kind: TrainingSessionType;
  title: string;
  subtitle: string;
  estimatedMinutes: number;
  dateKey: string;
  bookId?: string;
  bookTitle?: string;
  chapterId?: string;
  chapterIndex?: number;
  chapterTitle?: string;
  phrases: TrainingPhraseCard[];
  slashItems: TrainingSlashItem[];
  pacer: {
    title: string;
    totalWords: number;
    chunks: TrainingPacerChunk[];
  };
}

export interface TrainingSessionRecord {
  id: string;
  type: TrainingSessionType;
  bookId: string | null;
  bookTitle: string | null;
  chapterId: string | null;
  chapterIndex: number | null;
  chapterTitle: string | null;
  dateKey: string;
  durationSec: number;
  wpmScore: number;
  chunkAccuracy: number;
  phrasesReviewed: number;
  completedAt: string;
}

export interface DailyCalendarCell {
  dateKey: string;
  completed: boolean;
  sessions: number;
  bestWpm: number;
  avgAccuracy: number;
}

export interface TrainingTrendPoint {
  dateKey: string;
  wpm: number;
  accuracy: number;
  type: TrainingSessionType;
}

export interface DailyTrainingOverview {
  todayKey: string;
  completedToday: boolean;
  currentStreak: number;
  longestStreak: number;
  totalSessions: number;
  avgWpm: number;
  avgChunkAccuracy: number;
  dueVocabCount: number;
  recentDays: DailyCalendarCell[];
  trend: TrainingTrendPoint[];
  recentSessions: TrainingSessionRecord[];
}
