import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';
import { isEncryptedBackupBuffer } from '../lib/backup-archive.js';

function createDiskEnv(fetchImpl?: typeof fetch) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-backup-test-'));
  const config = loadConfig({ dataDir: tmpDir, envAuthPassword: null });
  const dbCtx = createDatabase(config.dbPath);
  const { app, services } = createAppWithServices({ config, dbCtx, fetchImpl });
  return {
    tmpDir,
    config,
    dbCtx,
    app,
    services,
    cleanup: () => {
      services.backupService.stopScheduler();
      dbCtx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

function createMockWebDavFetch() {
  const store = new Map<string, { data: Buffer; modified: string }>();

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method || 'GET').toUpperCase();
    const pathname = decodeURIComponent(url.pathname);
    const filename = path.posix.basename(pathname);

    if (method === 'MKCOL') {
      return new Response(null, { status: 201 });
    }

    if (method === 'PUT') {
      const body = init?.body as Uint8Array;
      store.set(filename, {
        data: Buffer.from(body),
        modified: new Date().toUTCString()
      });
      return new Response(null, { status: 201 });
    }

    if (method === 'PROPFIND') {
      const itemsXml = Array.from(store.entries())
        .map(
          ([name, entry]) => `
        <D:response>
          <D:href>/dav/ReadBookBackups/${encodeURIComponent(name)}</D:href>
          <D:propstat>
            <D:prop>
              <D:displayname>${name}</D:displayname>
              <D:getcontentlength>${entry.data.length}</D:getcontentlength>
              <D:getlastmodified>${entry.modified}</D:getlastmodified>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>`
        )
        .join('\n');

      return new Response(
        `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">${itemsXml}</D:multistatus>`,
        { status: 207, headers: { 'Content-Type': 'application/xml' } }
      );
    }

    if (method === 'GET') {
      const found = store.get(filename);
      if (!found) return new Response('Not found', { status: 404 });
      return new Response(new Uint8Array(found.data), { status: 200 });
    }

    if (method === 'DELETE') {
      store.delete(filename);
      return new Response(null, { status: 204 });
    }

    return new Response('Method Not Allowed', { status: 405 });
  };

  return { fetchImpl, store };
}

describe('Stage 7: SQLite Online Backup, Encryption & Remote WebDAV Restore', () => {
  it('exports consistent local backup, deletes data, and restores DB + files with safety rollback', async () => {
    const env = createDiskEnv();
    try {
      // Seed book + vocab phrase
      const book = env.services.bookService.seedSampleBook();
      env.services.vocabService.createOrUpsertItem({
        text: 'meeting group',
        lemma: 'meeting group',
        kind: 'phrase',
        meaning: '会议小组',
        phonetic: '',
        note: '整体词组',
        contextSentence: 'The meeting group met on Monday.',
        bookId: book.id,
        chapterId: book.chapters[0].id
      });

      // 1) Local export
      const exportRes = await env.app.request('/api/backups/local/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      expect(exportRes.status).toBe(200);
      const filename = exportRes.headers.get('x-backup-filename')!;
      expect(filename).toMatch(/^readbook-backup-.*\.zip$/);
      const backupBuf = Buffer.from(await exportRes.arrayBuffer());
      expect(backupBuf.length).toBeGreaterThan(500);

      // 2) Wipe book & vocab from live DB
      env.services.bookService.deleteBook(book.id);
      const itemsBefore = env.services.vocabService.listItems().items;
      for (const it of itemsBefore) env.services.vocabService.deleteItem(it.id);
      expect(env.services.bookService.listBooks()).toHaveLength(0);
      expect(env.services.vocabService.listItems().items).toHaveLength(0);

      // 3) Upload & restore local backup
      const form = new FormData();
      form.append('file', new File([new Uint8Array(backupBuf)], filename));
      const restoreRes = await env.app.request('/api/backups/local/restore', {
        method: 'POST',
        body: form
      });
      expect(restoreRes.status).toBe(200);
      const restored = await restoreRes.json();
      expect(restored.ok).toBe(true);
      expect(restored.restoredBooksCount).toBe(1);
      expect(restored.restoredVocabCount).toBe(1);
      expect(restored.rollbackFilename).toMatch(/^pre-restore-rollback-.*\.zip$/);

      // Verify rollback archive exists on disk & books/files came back!
      expect(fs.existsSync(path.join(env.config.backupsDir, restored.rollbackFilename))).toBe(true);
      expect(env.services.bookService.listBooks()).toHaveLength(1);
      expect(env.services.vocabService.listItems().items[0].text).toBe('meeting group');
      expect(fs.existsSync(path.join(env.config.booksDir, book.id, 'source.md'))).toBe(true);
    } finally {
      env.cleanup();
    }
  });

  it('encrypts archives with AES-256-GCM, rejects wrong password, and restores with right password', async () => {
    const env = createDiskEnv();
    try {
      const book = env.services.bookService.seedSampleBook();

      const exportRes = await env.app.request('/api/backups/local/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ encryptionPassword: 'super-secret-backup-key' })
      });
      expect(exportRes.status).toBe(200);
      const filename = exportRes.headers.get('x-backup-filename')!;
      expect(filename).toMatch(/\.rdbak$/);
      const encBuf = Buffer.from(await exportRes.arrayBuffer());
      expect(isEncryptedBackupBuffer(encBuf)).toBe(true);

      env.services.bookService.deleteBook(book.id);
      expect(env.services.bookService.listBooks()).toHaveLength(0);

      // Wrong password rejected cleanly
      const badForm = new FormData();
      badForm.append('file', new File([new Uint8Array(encBuf)], filename));
      badForm.append('encryptionPassword', 'wrong-password');
      const badRes = await env.app.request('/api/backups/local/restore', {
        method: 'POST',
        body: badForm
      });
      expect(badRes.status).toBe(400);
      expect(env.services.bookService.listBooks()).toHaveLength(0);

      // Correct password restores cleanly
      const goodForm = new FormData();
      goodForm.append('file', new File([new Uint8Array(encBuf)], filename));
      goodForm.append('encryptionPassword', 'super-secret-backup-key');
      const goodRes = await env.app.request('/api/backups/local/restore', {
        method: 'POST',
        body: goodForm
      });
      expect(goodRes.status).toBe(200);
      expect(env.services.bookService.listBooks()).toHaveLength(1);
    } finally {
      env.cleanup();
    }
  });

  it('supports WebDAV remote backup, automatic retention pruning, listing, and one-click remote restore', async () => {
    const dav = createMockWebDavFetch();
    const env = createDiskEnv(dav.fetchImpl);

    try {
      const book = env.services.bookService.seedSampleBook();

      // Configure WebDAV + encryption + retentionCount=2
      const cfgRes = await env.app.request('/api/backups/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'webdav',
          scheduleEnabled: false,
          cronExpression: '0 3 * * *',
          retentionCount: 2,
          encryptBackups: true,
          encryptionPassword: 'cloud-enc-password',
          webdav: {
            url: 'https://dav.example.com/dav',
            username: 'alice',
            password: 'dav-app-password',
            remotePath: '/ReadBookBackups'
          },
          s3: {
            endpoint: '',
            region: 'auto',
            bucket: '',
            prefix: 'readbook-backups/',
            accessKeyId: '',
            forcePathStyle: true
          }
        })
      });
      expect(cfgRes.status).toBe(200);
      const cfgData = await cfgRes.json();
      expect(cfgData.config.webdav.hasPassword).toBe(true);
      expect(cfgData.config.hasEncryptionPassword).toBe(true);
      // Never leak passwords
      expect(JSON.stringify(cfgData)).not.toContain('dav-app-password');
      expect(JSON.stringify(cfgData)).not.toContain('cloud-enc-password');

      // Test connection
      const testRes = await env.app.request('/api/backups/test-remote', { method: 'POST' });
      expect(testRes.status).toBe(200);
      expect((await testRes.json()).ok).toBe(true);

      // Seed 2 older synthetic backups so retention pruning (max 2) can be verified cleanly
      dav.store.set('readbook-backup-20260101-010000.rdbak', {
        data: Buffer.from('old1'),
        modified: new Date('2026-01-01T01:00:00Z').toUTCString()
      });
      dav.store.set('readbook-backup-20260102-010000.rdbak', {
        data: Buffer.from('old2'),
        modified: new Date('2026-01-02T01:00:00Z').toUTCString()
      });

      // Trigger real remote backup -> uploads new archive and prunes oldest down to 2!
      const runRes = await env.app.request('/api/backups/remote/now', { method: 'POST' });
      expect(runRes.status).toBe(201);
      const runData = await runRes.json();
      expect(runData.record.status).toBe('success');
      expect(runData.record.encrypted).toBe(true);
      expect(runData.prunedCount).toBe(1);

      const listRes = await env.app.request('/api/backups/remote/list');
      expect(listRes.status).toBe(200);
      const { files } = await listRes.json();
      expect(files).toHaveLength(2);
      const latestFilename = files[0].filename;
      expect(latestFilename).toBe(runData.record.filename);

      // Delete local book then restore directly from WebDAV!
      env.services.bookService.deleteBook(book.id);
      expect(env.services.bookService.listBooks()).toHaveLength(0);

      const remoteRestoreRes = await env.app.request('/api/backups/remote/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: latestFilename })
      });
      expect(remoteRestoreRes.status).toBe(200);
      const rr = await remoteRestoreRes.json();
      expect(rr.ok).toBe(true);
      expect(rr.restoredBooksCount).toBe(1);
      expect(env.services.bookService.listBooks()).toHaveLength(1);
    } finally {
      env.cleanup();
    }
  });

  it('rejects backups missing core tables, future schemaVersion, and oversized manifest entries without modifying live DB', async () => {
    const env = createDiskEnv();
    try {
      const book = env.services.bookService.seedSampleBook();
      const valid = await env.services.backupService.exportLocalBackup();

      const futureZip = await JSZip.loadAsync(valid.buffer);
      const manifest = JSON.parse(await futureZip.file('manifest.json')!.async('string'));
      futureZip.file(
        'manifest.json',
        JSON.stringify({ ...manifest, schemaVersion: manifest.schemaVersion + 10 })
      );
      const futureBuf = await futureZip.generateAsync({ type: 'nodebuffer' });
      await expect(env.services.backupService.restoreFromBuffer(futureBuf)).rejects.toThrow();

      const missingTableZip = await JSZip.loadAsync(valid.buffer);
      const dbBytes = await missingTableZip.file('readbook.db')!.async('nodebuffer');
      const tmpPath = path.join(env.tmpDir, 'drop-table.db');
      fs.writeFileSync(tmpPath, dbBytes);
      const { DatabaseSync } = await import('node:sqlite');
      const tempDb = new DatabaseSync(tmpPath);
      tempDb.exec('DROP TABLE vocab_items;');
      tempDb.close();
      const tamperedDbBytes = fs.readFileSync(tmpPath);
      missingTableZip.file('readbook.db', tamperedDbBytes);
      missingTableZip.file(
        'manifest.json',
        JSON.stringify({
          ...manifest,
          dbSha256: crypto.createHash('sha256').update(tamperedDbBytes).digest('hex')
        })
      );
      const missingTableBuf = await missingTableZip.generateAsync({ type: 'nodebuffer' });
      await expect(env.services.backupService.restoreFromBuffer(missingTableBuf)).rejects.toThrow();

      const hugeManifestZip = await JSZip.loadAsync(valid.buffer);
      hugeManifestZip.file('manifest.json', ' '.repeat(2 * 1024 * 1024) + JSON.stringify(manifest));
      const hugeManifestBuf = await hugeManifestZip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE'
      });
      await expect(env.services.backupService.restoreFromBuffer(hugeManifestBuf)).rejects.toThrow();

      const books = env.services.bookService.listBooks();
      expect(books).toHaveLength(1);
      expect(books[0].id).toBe(book.id);
    } finally {
      env.cleanup();
    }
  });
});
