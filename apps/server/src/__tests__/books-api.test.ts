import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createApp } from '../app.js';

function createDiskTestEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-books-api-'));
  const config = loadConfig({
    dataDir: tmpDir,
    envAuthPassword: null
  });
  const dbCtx = createDatabase(config.dbPath);
  const app = createApp({ config, dbCtx });
  return {
    tmpDir,
    config,
    dbCtx,
    app,
    cleanup: () => {
      dbCtx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

describe('Books Import, Shelf & Reader API', () => {
  it('supports seeding sample book, reading chapters, saving progress, updating, and deleting', async () => {
    const env = createDiskTestEnv();
    try {
      const seedRes = await env.app.request('/api/books/seed-sample', { method: 'POST' });
      expect(seedRes.status).toBe(201);
      const { book } = await seedRes.json();
      expect(book.title).toBe('From Word-by-Word to Chunk Reading');
      expect(book.totalChapters).toBe(2);

      // List books
      const listRes = await env.app.request('/api/books');
      expect(listRes.status).toBe(200);
      const listData = await listRes.json();
      expect(listData.books).toHaveLength(1);

      // Fetch Chapter 0
      const chRes = await env.app.request(`/api/books/${book.id}/chapters/0`);
      expect(chRes.status).toBe(200);
      const chData = await chRes.json();
      expect(chData.chapter.title).toContain('Chapter 1');
      expect(chData.paragraphs.length).toBeGreaterThanOrEqual(3);
      expect(chData.paragraphs[0].sentences[0].tokens).toContain('meeting');
      expect(chData.paragraphs[0].sentences[0].tokens).toContain('group');

      // Save progress on Chapter 1, paragraph 2
      const progRes = await env.app.request(`/api/books/${book.id}/chapters/1/progress`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ progressParagraph: 2 })
      });
      expect(progRes.status).toBe(200);

      const detailRes = await env.app.request(`/api/books/${book.id}`);
      const detail = await detailRes.json();
      expect(detail.lastChapterIndex).toBe(1);
      expect(detail.chapters[1].progressParagraph).toBe(2);

      // Rename book
      const patchRes = await env.app.request(`/api/books/${book.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Renamed Chunk Essay', author: 'Test Author' })
      });
      expect(patchRes.status).toBe(200);
      const patched = await patchRes.json();
      expect(patched.title).toBe('Renamed Chunk Essay');

      // Delete book removes DB rows and disk directory
      const bookDir = path.join(env.config.booksDir, book.id);
      expect(fs.existsSync(bookDir)).toBe(true);
      const delRes = await env.app.request(`/api/books/${book.id}`, { method: 'DELETE' });
      expect(delRes.status).toBe(200);
      expect(fs.existsSync(bookDir)).toBe(false);

      const afterList = await (await env.app.request('/api/books')).json();
      expect(afterList.books).toHaveLength(0);
    } finally {
      env.cleanup();
    }
  });

  it('imports pasted text and uploaded .epub files with cover serving', async () => {
    const env = createDiskTestEnv();
    try {
      // 1) Paste text import
      const pasteRes = await env.app.request('/api/books/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Daily Office Article',
          author: 'Jane Doe',
          sourceType: 'paste',
          preprocessMode: 'light',
          content:
            'The meeting group reviewed the roadmap carefully. In the long run, consistent habits pay off.'
        })
      });
      expect(pasteRes.status).toBe(201);
      const pasteData = await pasteRes.json();
      expect(pasteData.book.preprocessMode).toBe('light');
      expect(pasteData.book.chapters[0].sentenceCount).toBe(2);

      // 2) Multipart EPUB upload with cover
      const zip = new JSZip();
      zip.file(
        'META-INF/container.xml',
        `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
      );
      zip.file(
        'content.opf',
        `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Uploaded EPUB</dc:title><dc:creator>Author X</dc:creator></metadata><manifest><item id="c" href="cover.png" media-type="image/png" properties="cover-image"/><item id="p1" href="p1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="p1"/></spine></package>`
      );
      zip.file(
        'cover.png',
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64'
        )
      );
      zip.file(
        'p1.xhtml',
        `<html><body><h1>Opening</h1><p>This EPUB chapter parses cleanly into tokens.</p></body></html>`
      );
      const epubBuf = await zip.generateAsync({ type: 'nodebuffer' });

      const form = new FormData();
      form.append('file', new File([new Uint8Array(epubBuf)], 'sample.epub', { type: 'application/epub+zip' }));
      form.append('preprocessMode', 'standard');

      const uploadRes = await env.app.request('/api/books/import-file', {
        method: 'POST',
        body: form
      });
      expect(uploadRes.status).toBe(201);
      const uploadData = await uploadRes.json();
      expect(uploadData.book.title).toBe('Uploaded EPUB');
      expect(uploadData.book.sourceType).toBe('epub');
      expect(uploadData.book.coverUrl).toBe(`/api/books/${uploadData.book.id}/cover`);

      // Cover endpoint serves PNG
      const coverRes = await env.app.request(uploadData.book.coverUrl);
      expect(coverRes.status).toBe(200);
      expect(coverRes.headers.get('content-type')).toBe('image/png');
    } finally {
      env.cleanup();
    }
  });
});
