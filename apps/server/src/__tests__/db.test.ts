import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../db/index.js';

describe('SQLite Database & Migrations', () => {
  it('initializes WAL mode, foreign keys, and all v1 tables on disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-db-test-'));
    const dbPath = path.join(tmpDir, 'test.db');

    const dbCtx = createDatabase(dbPath);
    try {
      expect(dbCtx.journalMode).toBe('wal');
      expect(dbCtx.schemaVersion).toBe(4);

      const tables = dbCtx.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>;
      const tableNames = tables.map((t) => t.name);

      expect(tableNames).toEqual(
        expect.arrayContaining([
          'schema_migrations',
          'settings',
          'books',
          'chapters',
          'sentences',
          'phrase_cache',
          'phrase_lexicon',
          'word_roots',
          'vocab_items',
          'preprocess_jobs',
          'training_sessions',
          'backup_records'
        ])
      );

      dbCtx.reopen();
      expect(dbCtx.schemaVersion).toBe(4);

      const chapterCols = dbCtx.db
        .prepare("PRAGMA table_info('chapters')")
        .all() as Array<{ name: string }>;
      expect(chapterCols.map((c) => c.name)).toContain('glossary_json');
    } finally {
      dbCtx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces cascading deletes from books -> chapters -> sentences', () => {
    const dbCtx = createDatabase(':memory:');
    try {
      dbCtx.db
        .prepare(
          `INSERT INTO books (id, title, source_type) VALUES ('b1', 'Test Book', 'txt')`
        )
        .run();
      dbCtx.db
        .prepare(
          `INSERT INTO chapters (id, book_id, chapter_index, title, raw_text)
           VALUES ('c1', 'b1', 0, 'Chapter 1', 'The meeting group arrived.')`
        )
        .run();
      dbCtx.db
        .prepare(
          `INSERT INTO sentences (id, chapter_id, paragraph_index, sentence_index, text, tokens_json)
           VALUES ('s1', 'c1', 0, 0, 'The meeting group arrived.', '["The","meeting","group","arrived","."]')`
        )
        .run();

      dbCtx.db.prepare(`DELETE FROM books WHERE id = 'b1'`).run();

      const chapterCount = (
        dbCtx.db.prepare('SELECT COUNT(*) AS cnt FROM chapters').get() as { cnt: number }
      ).cnt;
      const sentenceCount = (
        dbCtx.db.prepare('SELECT COUNT(*) AS cnt FROM sentences').get() as { cnt: number }
      ).cnt;

      expect(chapterCount).toBe(0);
      expect(sentenceCount).toBe(0);
    } finally {
      dbCtx.close();
    }
  });
});
