import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from './migrations.js';

export interface DatabaseContext {
  db: DatabaseSync;
  dbPath: string;
  journalMode: string;
  schemaVersion: number;
  close: () => void;
  reopen: () => void;
}

function initializeConnection(dbPath: string): {
  db: DatabaseSync;
  journalMode: string;
  schemaVersion: number;
} {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');

    let journalMode = 'memory';
    if (dbPath !== ':memory:') {
      const row = db.prepare('PRAGMA journal_mode = WAL;').get() as { journal_mode?: string } | undefined;
      journalMode = String(row?.journal_mode ?? 'wal').toLowerCase();
      db.exec('PRAGMA synchronous = NORMAL;');
    }

    const schemaVersion = runMigrations(db);
    return { db, journalMode, schemaVersion };
  } catch (err) {
    try {
      db.close();
    } catch {}
    throw err;
  }
}

export function createDatabase(dbPath: string): DatabaseContext {
  let state = initializeConnection(dbPath);
  let closed = false;

  const ctx: DatabaseContext = {
    get db() {
      return state.db;
    },
    dbPath,
    get journalMode() {
      return state.journalMode;
    },
    get schemaVersion() {
      return state.schemaVersion;
    },
    close() {
      if (!closed) {
        state.db.close();
        closed = true;
      }
    },
    reopen() {
      if (!closed) {
        state.db.close();
        closed = true;
      }
      state = initializeConnection(dbPath);
      closed = false;
    }
  };

  return ctx;
}
