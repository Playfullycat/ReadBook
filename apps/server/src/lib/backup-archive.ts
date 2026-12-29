import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import JSZip from 'jszip';
import type { DatabaseContext } from '../db/index.js';
import { LATEST_SCHEMA_VERSION, runMigrations } from '../db/migrations.js';
import type { ServerConfig } from '../config.js';

const MAGIC_HEADER = Buffer.from('RDBK1', 'ascii');
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const MAX_ARCHIVE_ENTRIES = 2500;
const MAX_MANIFEST_BYTES = 1 * 1024 * 1024;
const MAX_DB_BYTES = 512 * 1024 * 1024;
const MAX_BOOKS_TOTAL_BYTES = 512 * 1024 * 1024;
const REQUIRED_CORE_TABLES = [
  'settings',
  'books',
  'chapters',
  'sentences',
  'vocab_items',
  'preprocess_jobs',
  'training_sessions',
  'backup_records'
];

async function readZipEntryBounded(
  entry: JSZip.JSZipObject,
  maxBytes: number,
  overflowMessage: string
): Promise<Buffer> {
  if (maxBytes < 0) {
    throw new Error(overflowMessage);
  }
  return new Promise<Buffer>((resolve, reject) => {
    const stream = entry.nodeStream('nodebuffer') as NodeJS.ReadableStream & {
      destroy?: (error?: Error) => void;
    };
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      if (typeof stream.destroy === 'function') {
        stream.destroy();
      }
      reject(err);
    };

    stream.on('data', (chunk: Buffer | Uint8Array | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(new Error(overflowMessage));
        return;
      }
      chunks.push(buf);
    });

    stream.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
  });
}

export interface BackupManifest {
  formatVersion: number;
  appVersion: string;
  schemaVersion: number;
  createdAt: string;
  dbSha256: string;
  bookFilesCount: number;
}

export interface CreatedBackupArchive {
  filename: string;
  buffer: Buffer;
  sha256: string;
  encrypted: boolean;
  manifest: BackupManifest;
}

export interface ExtractedBackupArchive {
  manifest: BackupManifest;
  dbBuffer: Buffer;
  bookFiles: Array<{ relPath: string; data: Buffer }>;
}

export function isEncryptedBackupBuffer(buf: Buffer): boolean {
  return buf.length > MAGIC_HEADER.length + SALT_LEN + IV_LEN + TAG_LEN &&
    buf.subarray(0, MAGIC_HEADER.length).equals(MAGIC_HEADER);
}

export function encryptArchiveBuffer(plainZip: Buffer, password: string): Buffer {
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = crypto.scryptSync(password, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainZip), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([MAGIC_HEADER, salt, iv, authTag, encrypted]);
}

export function decryptArchiveBuffer(encryptedBuf: Buffer, password: string): Buffer {
  if (!isEncryptedBackupBuffer(encryptedBuf)) {
    return encryptedBuf;
  }
  if (!password || password.trim().length === 0) {
    throw new Error('此备份归档已使用 AES-256-GCM 加密，请输入解密密码');
  }

  let offset = MAGIC_HEADER.length;
  const salt = encryptedBuf.subarray(offset, offset + SALT_LEN);
  offset += SALT_LEN;
  const iv = encryptedBuf.subarray(offset, offset + IV_LEN);
  offset += IV_LEN;
  const authTag = encryptedBuf.subarray(offset, offset + TAG_LEN);
  offset += TAG_LEN;
  const ciphertext = encryptedBuf.subarray(offset);

  try {
    const key = crypto.scryptSync(password, salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('备份解密失败：密码不正确或文件已被篡改/损坏');
  }
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function formatFilenameTimestamp(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

function collectFilesRecursively(baseDir: string, currentDir = baseDir): Array<{ relPosix: string; absPath: string }> {
  if (!fs.existsSync(currentDir)) return [];
  const results: Array<{ relPosix: string; absPath: string }> = [];
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(baseDir, absPath));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, absPath).split(path.sep).join('/');
      results.push({ relPosix: rel, absPath });
    }
  }
  return results;
}

export function countBookFiles(booksDir: string): number {
  return collectFilesRecursively(booksDir).length;
}

/**
 * Creates a transactionally consistent SQLite snapshot via `VACUUM INTO`,
 * bundles it with raw book/cover files + SHA-256 manifest into a zip archive,
 * and optionally encrypts the archive with AES-256-GCM.
 */
export async function createBackupArchive(params: {
  dbCtx: DatabaseContext;
  config: ServerConfig;
  encryptionPassword?: string;
  filenamePrefix?: string;
}): Promise<CreatedBackupArchive> {
  const { dbCtx, config } = params;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-bak-'));
  const snapshotPath = path.join(tmpDir, 'readbook.db');

  try {
    // SQLite online consistent snapshot (safe under active WAL mode!)
    const escapedPath = snapshotPath.replace(/'/g, "''");
    dbCtx.db.exec(`VACUUM INTO '${escapedPath}';`);

    const dbBuffer = fs.readFileSync(snapshotPath);
    const dbSha256 = sha256Hex(dbBuffer);

    const zip = new JSZip();
    zip.file('readbook.db', dbBuffer);

    let bookFilesCount = 0;
    if (config.dbPath !== ':memory:' && fs.existsSync(config.booksDir)) {
      const files = collectFilesRecursively(config.booksDir);
      for (const f of files) {
        zip.file(`books/${f.relPosix}`, fs.readFileSync(f.absPath));
        bookFilesCount++;
      }
    }

    const manifest: BackupManifest = {
      formatVersion: 1,
      appVersion: config.version,
      schemaVersion: dbCtx.schemaVersion,
      createdAt: new Date().toISOString(),
      dbSha256,
      bookFilesCount
    };
    zip.file('manifest.json', JSON.stringify(manifest, null, 2));

    const plainZip = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });

    const password = params.encryptionPassword?.trim();
    const encrypted = Boolean(password && password.length > 0);
    const finalBuffer = encrypted ? encryptArchiveBuffer(plainZip, password!) : plainZip;

    const prefix = params.filenamePrefix || 'readbook-backup';
    const ext = encrypted ? '.rdbak' : '.zip';
    const filename = `${prefix}-${formatFilenameTimestamp()}${ext}`;

    return {
      filename,
      buffer: finalBuffer,
      sha256: sha256Hex(finalBuffer),
      encrypted,
      manifest
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Decrypts (if needed), unzips, verifies SHA-256 + SQLite PRAGMA integrity_check + core tables,
 * and returns validated DB bytes + book resource files.
 */
export async function inspectAndExtractBackupArchive(
  rawBuffer: Buffer,
  decryptionPassword?: string
): Promise<ExtractedBackupArchive> {
  const plainZip = isEncryptedBackupBuffer(rawBuffer)
    ? decryptArchiveBuffer(rawBuffer, decryptionPassword ?? '')
    : rawBuffer;

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(plainZip);
  } catch {
    throw new Error('无效的备份文件：无法解压归档（请确认文件完整或是否为加密备份）');
  }

  if (Object.keys(zip.files).length > MAX_ARCHIVE_ENTRIES) {
    throw new Error('备份包内文件数量超出安全上限 (2500)');
  }

  const manifestEntry = zip.file('manifest.json');
  const dbEntry = zip.file('readbook.db');
  if (!manifestEntry || !dbEntry) {
    throw new Error('无效的 ReadBook 备份包：缺少 manifest.json 或 readbook.db');
  }

  const manifestBuf = await readZipEntryBounded(
    manifestEntry,
    MAX_MANIFEST_BYTES,
    '备份包清单 manifest.json 体积超过安全上限 (1MB)'
  );
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(manifestBuf.toString('utf8')) as BackupManifest;
  } catch {
    throw new Error('备份包清单 manifest.json 格式损坏');
  }

  if (
    typeof manifest.schemaVersion !== 'number' ||
    !Number.isInteger(manifest.schemaVersion) ||
    manifest.schemaVersion < 1 ||
    manifest.schemaVersion > LATEST_SCHEMA_VERSION
  ) {
    throw new Error('备份包数据库版本不兼容，请先升级 ReadBook 后再恢复');
  }

  const dbBuffer = await readZipEntryBounded(
    dbEntry,
    MAX_DB_BYTES,
    '备份数据库体积超过安全上限 (512MB)'
  );
  const actualHash = sha256Hex(dbBuffer);
  if (!manifest.dbSha256 || actualHash !== manifest.dbSha256) {
    throw new Error('数据库校验失败（SHA-256 缺失或不匹配），备份文件可能已损坏');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-verify-'));
  const verifyDbPath = path.join(tmpDir, 'verify.db');
  try {
    fs.writeFileSync(verifyDbPath, dbBuffer);
    const verifyDb = new DatabaseSync(verifyDbPath);
    try {
      const integrity = verifyDb.prepare('PRAGMA integrity_check;').get() as
        | { integrity_check?: string }
        | undefined;
      if (integrity?.integrity_check !== 'ok') {
        throw new Error('SQLite 数据库完整性检查未通过');
      }

      const tables = verifyDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      const names = new Set(tables.map((t) => t.name));
      for (const req of REQUIRED_CORE_TABLES) {
        if (!names.has(req)) {
          throw new Error(`备份数据库缺少核心数据表：${req}`);
        }
      }

      runMigrations(verifyDb);
    } finally {
      verifyDb.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const bookFiles: Array<{ relPath: string; data: Buffer }> = [];
  let booksTotalBytes = 0;
  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir || !entryName.startsWith('books/')) continue;
    const rawRel = entryName.slice('books/'.length);
    if (!rawRel || rawRel.includes('\\') || rawRel.includes('\0')) {
      continue;
    }
    const segments = rawRel.split('/').filter(Boolean);
    if (
      segments.length === 0 ||
      segments.some((seg) => seg === '.' || seg === '..')
    ) {
      continue;
    }
    const relPath = segments.join('/');
    const data = await readZipEntryBounded(
      entry,
      MAX_BOOKS_TOTAL_BYTES - booksTotalBytes,
      '备份包内书籍资源解压总大小超出安全上限 (512MB)'
    );
    booksTotalBytes += data.byteLength;
    bookFiles.push({ relPath, data });
  }

  return {
    manifest,
    dbBuffer,
    bookFiles
  };
}
