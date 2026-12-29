import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: '001_initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS books (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        source_type TEXT NOT NULL CHECK (source_type IN ('epub', 'txt', 'md', 'paste', 'ai_article', 'ai_novel')),
        cover_path TEXT,
        raw_file_path TEXT,
        level_tag TEXT,
        story_bible_json TEXT,
        preprocess_status TEXT NOT NULL DEFAULT 'none' CHECK (preprocess_status IN ('none', 'queued', 'processing', 'partial', 'done', 'failed')),
        preprocess_mode TEXT NOT NULL DEFAULT 'none' CHECK (preprocess_mode IN ('none', 'light', 'standard', 'deep')),
        total_chapters INTEGER NOT NULL DEFAULT 0,
        word_count INTEGER NOT NULL DEFAULT 0,
        last_chapter_index INTEGER NOT NULL DEFAULT 0,
        last_read_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS chapters (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        chapter_index INTEGER NOT NULL,
        title TEXT NOT NULL,
        raw_text TEXT NOT NULL,
        word_count INTEGER NOT NULL DEFAULT 0,
        analysis_status TEXT NOT NULL DEFAULT 'none' CHECK (analysis_status IN ('none', 'queued', 'processing', 'partial', 'done', 'failed')),
        analysis_level TEXT NOT NULL DEFAULT 'none' CHECK (analysis_level IN ('none', 'light', 'standard', 'deep')),
        progress_paragraph INTEGER NOT NULL DEFAULT 0,
        pre_reading_done INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(book_id, chapter_index)
      );

      CREATE TABLE IF NOT EXISTS sentences (
        id TEXT PRIMARY KEY,
        chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
        paragraph_index INTEGER NOT NULL,
        sentence_index INTEGER NOT NULL,
        text TEXT NOT NULL,
        tokens_json TEXT NOT NULL,
        ai_chunks_json TEXT,
        user_chunks_json TEXT,
        active_chunk_source TEXT NOT NULL DEFAULT 'ai' CHECK (active_chunk_source IN ('ai', 'user')),
        phrases_json TEXT,
        translation TEXT,
        grammar_json TEXT,
        analyzed_level TEXT NOT NULL DEFAULT 'none' CHECK (analyzed_level IN ('none', 'light', 'standard', 'deep')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(chapter_id, paragraph_index, sentence_index)
      );

      CREATE TABLE IF NOT EXISTS phrase_cache (
        id TEXT PRIMARY KEY,
        normalized_phrase TEXT NOT NULL,
        context_hash TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(normalized_phrase, context_hash)
      );

      CREATE TABLE IF NOT EXISTS vocab_items (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        lemma TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'phrase' CHECK (kind IN ('phrase', 'chunk', 'word')),
        meaning TEXT NOT NULL,
        phonetic TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        context_sentence TEXT NOT NULL DEFAULT '',
        book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
        chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
        mastery_level INTEGER NOT NULL DEFAULT 0,
        srs_repetitions INTEGER NOT NULL DEFAULT 0,
        srs_ease REAL NOT NULL DEFAULT 2.5,
        srs_interval_days REAL NOT NULL DEFAULT 1,
        next_review_at TEXT NOT NULL DEFAULT (datetime('now')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS preprocess_jobs (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        target_chapters_json TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('light', 'standard', 'deep')),
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'paused', 'done', 'failed', 'cancelled')),
        processed_units INTEGER NOT NULL DEFAULT 0,
        total_units INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS training_sessions (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL CHECK (type IN ('pre_reading', 'daily')),
        book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
        chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
        date_key TEXT NOT NULL,
        duration_sec INTEGER NOT NULL DEFAULT 0,
        wpm_score INTEGER NOT NULL DEFAULT 0,
        chunk_accuracy REAL NOT NULL DEFAULT 0,
        phrases_reviewed INTEGER NOT NULL DEFAULT 0,
        details_json TEXT,
        completed_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS backup_records (
        id TEXT PRIMARY KEY,
        target TEXT NOT NULL CHECK (target IN ('local', 'webdav', 's3')),
        filename TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL DEFAULT '',
        encrypted INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('success', 'failed')),
        error_message TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_chapters_book_order ON chapters(book_id, chapter_index);
      CREATE INDEX IF NOT EXISTS idx_sentences_chapter_pos ON sentences(chapter_id, paragraph_index, sentence_index);
      CREATE INDEX IF NOT EXISTS idx_vocab_next_review ON vocab_items(next_review_at);
      CREATE INDEX IF NOT EXISTS idx_vocab_book ON vocab_items(book_id);
      CREATE INDEX IF NOT EXISTS idx_jobs_status ON preprocess_jobs(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_training_date ON training_sessions(type, date_key);
      CREATE INDEX IF NOT EXISTS idx_backup_created ON backup_records(created_at DESC);
    `
  },
  {
    version: 2,
    name: '002_chapter_glossary',
    sql: `
      ALTER TABLE chapters ADD COLUMN glossary_json TEXT;
    `
  },
  {
    version: 3,
    name: '003_phrase_lexicon',
    sql: `
      CREATE TABLE IF NOT EXISTS phrase_lexicon (
        normalized_lemma TEXT PRIMARY KEY,
        lemma TEXT NOT NULL,
        variants_json TEXT NOT NULL DEFAULT '[]',
        type TEXT NOT NULL DEFAULT '固定搭配',
        meaning TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'ai' CHECK (source IN ('ai', 'web_ai', 'studio', 'user')),
        hit_count INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_phrase_lexicon_hits ON phrase_lexicon(hit_count DESC, updated_at DESC);
    `
  },
  {
    version: 4,
    name: '004_word_roots',
    sql: `
      CREATE TABLE IF NOT EXISTS word_roots (
        normalized_lemma TEXT PRIMARY KEY,
        lemma TEXT NOT NULL,
        morphemes_json TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'ai' CHECK (source IN ('ai')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `
  }
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export function runMigrations(db: DatabaseSync): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((r) => Number(r.version)));

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) {
      continue;
    }

    db.exec('BEGIN');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
        migration.version,
        migration.name
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const latest = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations')
    .get() as { version: number };

  return Number(latest.version);
}
