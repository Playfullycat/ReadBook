import type { DatabaseSync } from 'node:sqlite';
import type { ChapterGlossaryEntry } from '@readbook/shared';
import { normalizeLookupToken } from '../lib/offline-dictionary.js';

export function glossaryEntryKey(entry: ChapterGlossaryEntry): string {
  return (
    normalizeLookupToken(entry.lemma) ||
    normalizeLookupToken(entry.word) ||
    entry.word.toLowerCase().trim()
  );
}

export function mergeGlossaryEntries(
  lists: ChapterGlossaryEntry[][]
): ChapterGlossaryEntry[] {
  const merged = new Map<string, ChapterGlossaryEntry>();
  for (const list of lists) {
    for (const entry of list) {
      const key = glossaryEntryKey(entry);
      if (!key) continue;
      const prev = merged.get(key);
      merged.set(key, {
        ...entry,
        phonetic: entry.phonetic || prev?.phonetic
      });
    }
  }
  return Array.from(merged.values());
}

export function loadCumulativeChapterGlossary(
  db: DatabaseSync,
  bookId: string,
  upToChapterIndex: number
): ChapterGlossaryEntry[] {
  const rows = db
    .prepare(
      `SELECT glossary_json
       FROM chapters
       WHERE book_id = ? AND chapter_index <= ? AND glossary_json IS NOT NULL
       ORDER BY chapter_index ASC`
    )
    .all(bookId, upToChapterIndex) as Array<{ glossary_json: string | null }>;

  const lists: ChapterGlossaryEntry[][] = [];
  for (const row of rows) {
    if (!row.glossary_json) continue;
    try {
      const parsed = JSON.parse(row.glossary_json) as unknown;
      if (Array.isArray(parsed)) {
        lists.push(parsed as ChapterGlossaryEntry[]);
      }
    } catch {}
  }
  return mergeGlossaryEntries(lists);
}
