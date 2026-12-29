import crypto from 'node:crypto';
import type {
  CreateVocabItemInput,
  UpdateVocabItemInput,
  VocabItemKind,
  VocabItemRecord,
  VocabListResponse,
  VocabStats,
  WordRootsInfo
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import { lookupCachedOrOfflineWordRoots } from './word-roots.service.js';

interface VocabRow {
  id: string;
  text: string;
  lemma: string;
  kind: VocabItemKind;
  meaning: string;
  phonetic: string;
  note: string;
  context_sentence: string;
  book_id: string | null;
  book_title: string | null;
  chapter_id: string | null;
  chapter_index: number | null;
  chapter_title: string | null;
  mastery_level: number;
  srs_repetitions: number;
  srs_ease: number;
  srs_interval_days: number;
  next_review_at: string;
  created_at: string;
  updated_at: string;
}

function mapVocabRow(row: VocabRow, wordRoots?: WordRootsInfo | null): VocabItemRecord {
  return {
    id: row.id,
    text: row.text,
    lemma: row.lemma,
    kind: row.kind,
    meaning: row.meaning,
    phonetic: row.phonetic,
    ...(row.kind === 'word' ? { wordRoots: wordRoots ?? null } : {}),
    note: row.note,
    contextSentence: row.context_sentence,
    bookId: row.book_id,
    bookTitle: row.book_title,
    chapterId: row.chapter_id,
    chapterIndex: row.chapter_index !== null && row.chapter_index !== undefined ? Number(row.chapter_index) : null,
    chapterTitle: row.chapter_title,
    masteryLevel: Number(row.mastery_level),
    srsRepetitions: Number(row.srs_repetitions),
    srsEase: Number(row.srs_ease),
    srsIntervalDays: Number(row.srs_interval_days),
    nextReviewAt: row.next_review_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export interface Sm2NextState {
  repetitions: number;
  ease: number;
  intervalDays: number;
  masteryLevel: number;
  nextReviewAtSql: string;
}

const REVIEW_QUALITY = {
  AGAIN: 1,
  HARD: 2,
  GOOD: 3,
  EASY: 4
} as const;

const SIX_HOURS_IN_DAYS = 0.25;
const MAX_SM2_INTERVAL_DAYS = 3650;

export function computeSm2Schedule(
  current: {
    repetitions: number;
    ease: number;
    intervalDays: number;
    masteryLevel: number;
  },
  quality: 1 | 2 | 3 | 4,
  now = new Date()
): Sm2NextState {
  let repetitions =
    Number.isFinite(current.repetitions) && current.repetitions > 0
      ? Math.floor(current.repetitions)
      : 0;
  let ease =
    Number.isFinite(current.ease) && current.ease >= 1.3
      ? Math.min(3.0, current.ease)
      : 2.5;
  let intervalDays =
    Number.isFinite(current.intervalDays) && current.intervalDays > 0
      ? Math.min(MAX_SM2_INTERVAL_DAYS, current.intervalDays)
      : 1;
  let masteryLevel =
    Number.isFinite(current.masteryLevel) && current.masteryLevel >= 0
      ? Math.min(5, Math.floor(current.masteryLevel))
      : 0;

  if (quality === REVIEW_QUALITY.AGAIN) {
    repetitions = 0;
    ease = Math.max(1.3, Number((ease - 0.2).toFixed(2)));
    intervalDays = SIX_HOURS_IN_DAYS;
    masteryLevel = Math.max(0, masteryLevel - 1);
  } else if (quality === REVIEW_QUALITY.HARD) {
    repetitions = Math.max(1, repetitions);
    ease = Math.max(1.3, Number((ease - 0.15).toFixed(2)));
    intervalDays = Math.min(
      MAX_SM2_INTERVAL_DAYS,
      Math.max(1, Number((intervalDays * 1.2).toFixed(1)))
    );
    masteryLevel = Math.min(5, Math.max(1, masteryLevel));
  } else if (quality === REVIEW_QUALITY.GOOD) {
    if (repetitions === 0) {
      intervalDays = 1;
    } else if (repetitions === 1) {
      intervalDays = 6;
    } else {
      intervalDays = Math.min(MAX_SM2_INTERVAL_DAYS, Math.round(intervalDays * ease));
    }
    repetitions += 1;
    masteryLevel = Math.min(5, masteryLevel + 1);
  } else {
    if (repetitions === 0) {
      intervalDays = 4;
    } else {
      intervalDays = Math.min(
        MAX_SM2_INTERVAL_DAYS,
        Math.max(4, Math.round(intervalDays * ease * 1.3))
      );
    }
    repetitions += 1;
    ease = Math.min(3.0, Number((ease + 0.15).toFixed(2)));
    masteryLevel = Math.min(5, masteryLevel + 2);
  }

  const nextDate = new Date(now.getTime() + intervalDays * 24 * 60 * 60 * 1000);
  const nextReviewAtSql = nextDate.toISOString().replace('T', ' ').slice(0, 19);

  return {
    repetitions,
    ease,
    intervalDays,
    masteryLevel,
    nextReviewAtSql
  };
}

export class VocabService {
  constructor(private readonly dbCtx: DatabaseContext) {}

  private hydrateRow(row: VocabRow): VocabItemRecord {
    if (row.kind !== 'word') {
      return mapVocabRow(row);
    }
    const primary = row.lemma?.trim() || row.text;
    let wordRoots = lookupCachedOrOfflineWordRoots(this.dbCtx.db, primary);
    if (!wordRoots && row.text && primary !== row.text) {
      wordRoots = lookupCachedOrOfflineWordRoots(this.dbCtx.db, row.text);
    }
    return mapVocabRow(row, wordRoots);
  }

  private selectBaseQuery = `
    SELECT
      v.*,
      b.title AS book_title,
      c.chapter_index AS chapter_index,
      c.title AS chapter_title
    FROM vocab_items v
    LEFT JOIN books b ON b.id = v.book_id
    LEFT JOIN chapters c ON c.id = v.chapter_id
  `;

  getStats(): VocabStats {
    const row = this.dbCtx.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN next_review_at <= datetime('now') THEN 1 ELSE 0 END) AS due_count,
           SUM(CASE WHEN mastery_level >= 4 THEN 1 ELSE 0 END) AS mastered_count,
           SUM(CASE WHEN kind = 'phrase' THEN 1 ELSE 0 END) AS phrase_count,
           SUM(CASE WHEN kind = 'chunk' THEN 1 ELSE 0 END) AS chunk_count,
           SUM(CASE WHEN kind = 'word' THEN 1 ELSE 0 END) AS word_count
         FROM vocab_items`
      )
      .get() as {
      total: number;
      due_count: number | null;
      mastered_count: number | null;
      phrase_count: number | null;
      chunk_count: number | null;
      word_count: number | null;
    };

    return {
      total: Number(row.total ?? 0),
      dueCount: Number(row.due_count ?? 0),
      masteredCount: Number(row.mastered_count ?? 0),
      phraseCount: Number(row.phrase_count ?? 0),
      chunkCount: Number(row.chunk_count ?? 0),
      wordCount: Number(row.word_count ?? 0)
    };
  }

  listItems(filters: {
    q?: string;
    kind?: VocabItemKind;
    bookId?: string;
    dueOnly?: boolean;
    limit?: number;
  } = {}): VocabListResponse {
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (filters.q?.trim()) {
      const like = `%${filters.q.trim().toLowerCase()}%`;
      conditions.push(
        '(LOWER(v.text) LIKE ? OR LOWER(v.lemma) LIKE ? OR LOWER(v.meaning) LIKE ? OR LOWER(v.context_sentence) LIKE ?)'
      );
      params.push(like, like, like, like);
    }

    if (filters.kind) {
      conditions.push('v.kind = ?');
      params.push(filters.kind);
    }

    if (filters.bookId) {
      conditions.push('v.book_id = ?');
      params.push(filters.bookId);
    }

    if (filters.dueOnly) {
      conditions.push("v.next_review_at <= datetime('now')");
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderClause = filters.dueOnly
      ? 'ORDER BY v.next_review_at ASC, v.mastery_level ASC'
      : 'ORDER BY v.created_at DESC';
    const limitClause = filters.limit ? `LIMIT ${Math.max(1, Math.min(200, filters.limit))}` : 'LIMIT 300';

    const rows = this.dbCtx.db
      .prepare(`${this.selectBaseQuery} ${whereClause} ${orderClause} ${limitClause}`)
      .all(...params) as unknown as VocabRow[];

    return {
      items: rows.map((row) => this.hydrateRow(row)),
      stats: this.getStats()
    };
  }

  getItem(id: string): VocabItemRecord | null {
    const row = this.dbCtx.db
      .prepare(`${this.selectBaseQuery} WHERE v.id = ?`)
      .get(id) as unknown as VocabRow | undefined;
    return row ? this.hydrateRow(row) : null;
  }

  createOrUpsertItem(input: CreateVocabItemInput): { item: VocabItemRecord; alreadyExisted: boolean } {
    const validBookId =
      input.bookId &&
      this.dbCtx.db.prepare('SELECT 1 FROM books WHERE id = ?').get(input.bookId)
        ? input.bookId
        : null;
    const validChapterId =
      input.chapterId &&
      this.dbCtx.db.prepare('SELECT 1 FROM chapters WHERE id = ?').get(input.chapterId)
        ? input.chapterId
        : null;

    const normalizedText = input.text.trim().toLowerCase();
    const existing = this.dbCtx.db
      .prepare(
        `SELECT id FROM vocab_items
         WHERE LOWER(text) = ? AND COALESCE(book_id, '') = COALESCE(?, '')
         LIMIT 1`
      )
      .get(normalizedText, validBookId) as { id: string } | undefined;

    if (existing) {
      this.dbCtx.db
        .prepare(
          `UPDATE vocab_items
           SET meaning = ?,
               note = CASE WHEN ? != '' THEN ? ELSE note END,
               context_sentence = CASE WHEN ? != '' THEN ? ELSE context_sentence END,
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(
          input.meaning.trim(),
          input.note ?? '',
          input.note ?? '',
          input.contextSentence ?? '',
          input.contextSentence ?? '',
          existing.id
        );
      return { item: this.getItem(existing.id)!, alreadyExisted: true };
    }

    const id = crypto.randomUUID();
    this.dbCtx.db
      .prepare(
        `INSERT INTO vocab_items (
           id, text, lemma, kind, meaning, phonetic, note,
           context_sentence, book_id, chapter_id,
           mastery_level, srs_repetitions, srs_ease, srs_interval_days, next_review_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 2.5, 1, datetime('now'))`
      )
      .run(
        id,
        input.text.trim(),
        (input.lemma?.trim() || input.text.trim().toLowerCase()),
        input.kind,
        input.meaning.trim(),
        input.phonetic?.trim() || '',
        input.note?.trim() || '',
        input.contextSentence?.trim() || '',
        validBookId,
        validChapterId
      );

    return { item: this.getItem(id)!, alreadyExisted: false };
  }

  updateItem(id: string, input: UpdateVocabItemInput): VocabItemRecord | null {
    const existing = this.getItem(id);
    if (!existing) return null;

    this.dbCtx.db
      .prepare(
        `UPDATE vocab_items
         SET meaning = ?, note = ?, kind = ?, mastery_level = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(
        input.meaning ?? existing.meaning,
        input.note ?? existing.note,
        input.kind ?? existing.kind,
        input.masteryLevel ?? existing.masteryLevel,
        id
      );

    return this.getItem(id);
  }

  reviewItem(id: string, quality: 1 | 2 | 3 | 4): VocabItemRecord | null {
    const existing = this.getItem(id);
    if (!existing) return null;

    const next = computeSm2Schedule(
      {
        repetitions: existing.srsRepetitions,
        ease: existing.srsEase,
        intervalDays: existing.srsIntervalDays,
        masteryLevel: existing.masteryLevel
      },
      quality
    );

    this.dbCtx.db
      .prepare(
        `UPDATE vocab_items
         SET mastery_level = ?,
             srs_repetitions = ?,
             srs_ease = ?,
             srs_interval_days = ?,
             next_review_at = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(
        next.masteryLevel,
        next.repetitions,
        next.ease,
        next.intervalDays,
        next.nextReviewAtSql,
        id
      );

    return this.getItem(id);
  }

  deleteItem(id: string): boolean {
    const res = this.dbCtx.db.prepare('DELETE FROM vocab_items WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }
}
