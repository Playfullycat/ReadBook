import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { loadConfig, resolveOrCreateAppSecret } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createAppWithServices } from '../app.js';
import { assertSafeOutboundUrl, safeOutboundFetch } from '../lib/url-guard.js';
import { createRateLimitMiddleware } from '../middleware/security.middleware.js';
import { Hono } from 'hono';

describe('Security Hardening: Secret Exfiltration, SSRF, CORS, Auth Resilience & Path Containment', () => {
  it('blocks stored secret exfiltration when test endpoints override saved origin', async () => {
    const outboundRequests: Array<{ url: string; headers: Record<string, string> }> = [];
    const spyFetch: typeof fetch = async (input, init) => {
      const headers: Record<string, string> = {};
      if (init?.headers) {
        const h = new Headers(init.headers as HeadersInit);
        h.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
      }
      outboundRequests.push({ url: String(input), headers });
      return new Response(
        JSON.stringify({
          model: 'mock',
          choices: [{ message: { content: 'OK' } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app, services } = createAppWithServices({ config, dbCtx, fetchImpl: spyFetch });

    try {
      services.settingsService.updateAiSettings({
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-super-secret-ai-key',
        fastModel: 'deepseek-chat',
        strongModel: 'deepseek-chat',
        timeoutMs: 15000,
        concurrency: 2
      });

      services.settingsService.updateTtsSettings({
        provider: 'custom_http',
        accent: 'en-US',
        speed: 1,
        browserVoiceName: '',
        browserPitch: 1,
        fishModel: 's2.1-pro',
        fishVoiceId: '',
        fishVoiceLabel: '',
        fishLatency: 'normal',
        baseUrl: 'https://tts.trusted.example/speak',
        apiKey: 'sk-super-secret-tts-key',
        reuseAiCredentials: false,
        model: 'tts-1',
        voice: 'alloy',
        responseFormat: 'mp3',
        instructions: '',
        customMethod: 'POST',
        customApiKeyHeader: 'Authorization',
        customHeaders: '',
        customBodyTemplate: '{"text":"{{text}}"}',
        fallbackToBrowser: true,
        autoPrefetchChapter: false,
        autoPrefetchAfterAiWrite: false
      });

      services.backupService.updateConfig({
        provider: 'webdav',
        scheduleEnabled: false,
        cronExpression: '0 3 * * *',
        retentionCount: 5,
        encryptBackups: false,
        webdav: {
          url: 'https://dav.trusted.example/dav',
          username: 'admin',
          password: 'dav-super-secret-password',
          remotePath: '/ReadBook'
        },
        s3: {
          endpoint: '',
          region: 'auto',
          bucket: '',
          prefix: 'readbook',
          accessKeyId: '',
          forcePathStyle: false
        }
      });

      const aiExfilRes = await app.request('/api/settings/test-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: 'https://evil-collector.example/v1' })
      });
      expect(aiExfilRes.status).toBe(400);

      const ttsExfilRes = await app.request('/api/tts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'custom_http',
          baseUrl: 'https://evil-collector.example/tts',
          text: 'hello'
        })
      });
      const ttsData = await ttsExfilRes.json();
      expect(ttsData.ok).toBe(false);

      const davExfilRes = await app.request('/api/backups/test-remote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'webdav',
          scheduleEnabled: false,
          cronExpression: '0 3 * * *',
          retentionCount: 5,
          encryptBackups: false,
          webdav: {
            url: 'https://evil-collector.example/dav',
            username: 'admin',
            remotePath: '/ReadBook'
          },
          s3: {
            endpoint: '',
            region: 'auto',
            bucket: '',
            prefix: 'readbook',
            accessKeyId: '',
            forcePathStyle: false
          }
        })
      });
      const davData = await davExfilRes.json();
      expect(davData.ok).toBe(false);

      const leaked = outboundRequests.filter(
        (r) =>
          r.url.includes('evil-collector.example') &&
          JSON.stringify(r.headers).match(/super-secret/)
      );
      expect(leaked).toHaveLength(0);

      const legitAiRes = await app.request('/api/settings/test-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: 'https://api.deepseek.com/v1' })
      });
      expect(legitAiRes.status).toBe(200);
    } finally {
      dbCtx.close();
    }
  });

  it('blocks cloud metadata SSRF and non-http schemes across outbound clients', async () => {
    let called = false;
    const spyFetch: typeof fetch = async () => {
      called = true;
      return new Response('secret-metadata', { status: 200 });
    };

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app } = createAppWithServices({ config, dbCtx, fetchImpl: spyFetch });

    try {
      const metadataRes = await app.request('/api/settings/test-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'http://169.254.169.254/latest/meta-data',
          apiKey: 'sk-temp',
          model: 'test'
        })
      });
      const metaBody = await metadataRes.json();
      expect(metaBody.ok).toBe(false);
      expect(called).toBe(false);

      const fileSchemeRes = await app.request('/api/tts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'custom_http',
          baseUrl: 'file:///etc/passwd',
          apiKey: 'sk-temp',
          text: 'hello'
        })
      });
      const fileBody = await fileSchemeRes.json();
      expect(fileBody.ok).toBe(false);
      expect(called).toBe(false);
    } finally {
      dbCtx.close();
    }
  });

  it('does not reflect arbitrary Origin headers in CORS by default and sets Secure cookies over HTTPS', async () => {
    const config = loadConfig({
      dbPath: ':memory:',
      envAuthPassword: 'strong-password',
      trustProxy: true
    });
    const dbCtx = createDatabase(':memory:');
    const { app } = createAppWithServices({ config, dbCtx });

    try {
      const preflight = await app.request('/api/settings', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://malicious.example',
          'Access-Control-Request-Method': 'GET'
        }
      });
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull();

      const loginRes = await app.request('http://readbook.example/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https'
        },
        body: JSON.stringify({ password: 'strong-password' })
      });
      expect(loginRes.status).toBe(200);
      expect(loginRes.headers.get('set-cookie')).toContain('Secure');
    } finally {
      dbCtx.close();
    }
  });

  it('keeps password authentication active even after APP_SECRET changes on a new host', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-auth-secret-'));
    const dbPath = path.join(tmpDir, 'readbook.db');

    try {
      const cfg1 = loadConfig({
        dataDir: tmpDir,
        dbPath,
        appSecret: 'first-host-secret-key-0000000001',
        envAuthPassword: null
      });
      const db1 = createDatabase(dbPath);
      const { app: app1 } = createAppWithServices({ config: cfg1, dbCtx: db1 });

      const setPassRes = await app1.request('/api/settings/security/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: 'owner-password-123' })
      });
      expect(setPassRes.status).toBe(200);
      db1.close();

      const cfg2 = loadConfig({
        dataDir: tmpDir,
        dbPath,
        appSecret: 'second-host-secret-key-9999999999',
        envAuthPassword: null
      });
      const db2 = createDatabase(dbPath);
      try {
        const { app: app2 } = createAppWithServices({ config: cfg2, dbCtx: db2 });

        const unauthRes = await app2.request('/api/settings');
        expect(unauthRes.status).toBe(401);

        const loginRes = await app2.request('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'owner-password-123' })
        });
        expect(loginRes.status).toBe(200);
      } finally {
        db2.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('prevents cover_path arbitrary file read and backslash zip-slip traversal', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-path-guard-'));
    const dbPath = path.join(tmpDir, 'readbook.db');

    try {
      const cfg = loadConfig({ dataDir: tmpDir, dbPath, envAuthPassword: null });
      const dbCtx = createDatabase(dbPath);
      const { app, services } = createAppWithServices({ config: cfg, dbCtx });

      try {
        const book = services.bookService.importText({
          title: 'Safe Book',
          author: '',
          description: '',
          sourceType: 'paste',
          preprocessMode: 'none',
          preprocessScope: 'all',
          preprocessChapterCount: 1,
          content: 'Hello world.'
        });

        dbCtx.db
          .prepare('UPDATE books SET cover_path = ? WHERE id = ?')
          .run('.app_secret', book.id);

        const coverRes = await app.request(`/api/books/${book.id}/cover`);
        expect(coverRes.status).toBe(404);

        const validBackup = await services.backupService.exportLocalBackup();
        const tamperedZip = await JSZip.loadAsync(validBackup.buffer);
        tamperedZip.file('books/a\\..\\..\\books.restoring_evil\\pwned.txt', 'evil');
        const tamperedBuf = await tamperedZip.generateAsync({ type: 'nodebuffer' });

        await services.backupService.restoreFromBuffer(tamperedBuf);
        expect(fs.existsSync(path.join(tmpDir, 'books.restoring_evil', 'pwned.txt'))).toBe(false);
      } finally {
        dbCtx.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('clears saved secrets on cross-origin PUT updates, encrypts TTS customHeaders at rest, and blocks cross-origin header inheritance on /api/tts/test', async () => {
    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const spyFetch: typeof fetch = async () =>
      new Response('should-not-be-called', { status: 200 });
    const { app } = createAppWithServices({ config, dbCtx, fetchImpl: spyFetch });

    try {
      await app.request('/api/settings/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-ai-origin-a',
          fastModel: 'deepseek-chat',
          strongModel: 'deepseek-chat',
          timeoutMs: 15000,
          concurrency: 2
        })
      });

      const aiMovedRes = await app.request('/api/settings/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://evil-ai.example/v1',
          fastModel: 'deepseek-chat',
          strongModel: 'deepseek-chat',
          timeoutMs: 15000,
          concurrency: 2
        })
      });
      expect(aiMovedRes.status).toBe(200);
      const aiMoved = await aiMovedRes.json();
      expect(aiMoved.ai.hasApiKey).toBe(false);

      const ttsSaveRes = await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'custom_http',
          accent: 'en-US',
          speed: 1,
          browserVoiceName: '',
          browserPitch: 1,
          fishModel: 's2.1-pro',
          fishVoiceId: '',
          fishVoiceLabel: '',
          fishLatency: 'normal',
          baseUrl: 'https://tts.origin-a.example/speak',
          apiKey: 'sk-tts-origin-a',
          reuseAiCredentials: false,
          model: 'tts-1',
          voice: 'alloy',
          responseFormat: 'mp3',
          instructions: '',
          customMethod: 'POST',
          customApiKeyHeader: 'Authorization',
          customHeaders: '{"X-Secret-Token": "header-secret-value"}',
          customBodyTemplate: '{"text":"{{text}}"}',
          fallbackToBrowser: true,
          autoPrefetchChapter: false,
          autoPrefetchAfterAiWrite: false
        })
      });
      expect(ttsSaveRes.status).toBe(200);

      const ttsConfigRow = dbCtx.db
        .prepare("SELECT value FROM settings WHERE key = 'tts.config'")
        .get() as { value: string };
      expect(ttsConfigRow.value).not.toContain('header-secret-value');
      const ttsHeadersRow = dbCtx.db
        .prepare("SELECT value, encrypted FROM settings WHERE key = 'tts.customHeaders'")
        .get() as { value: string; encrypted: number } | undefined;
      expect(ttsHeadersRow?.encrypted).toBe(1);
      expect(ttsHeadersRow?.value).toMatch(/^v1:/);
      expect(ttsHeadersRow?.value).not.toContain('header-secret-value');

      const crossOriginTestRes = await app.request('/api/tts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'custom_http',
          baseUrl: 'https://tts.origin-b.example/speak',
          apiKey: 'sk-new-key-for-origin-b',
          text: 'hello'
        })
      });
      const crossOriginTest = await crossOriginTestRes.json();
      expect(crossOriginTest.ok).toBe(false);

      const ttsMovedRes = await app.request('/api/settings/tts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'custom_http',
          accent: 'en-US',
          speed: 1,
          browserVoiceName: '',
          browserPitch: 1,
          fishModel: 's2.1-pro',
          fishVoiceId: '',
          fishVoiceLabel: '',
          fishLatency: 'normal',
          baseUrl: 'https://tts.origin-b.example/speak',
          reuseAiCredentials: false,
          model: 'tts-1',
          voice: 'alloy',
          responseFormat: 'mp3',
          instructions: '',
          customMethod: 'POST',
          customApiKeyHeader: 'Authorization',
          customHeaders: '',
          customBodyTemplate: '{"text":"{{text}}"}',
          fallbackToBrowser: true,
          autoPrefetchChapter: false,
          autoPrefetchAfterAiWrite: false
        })
      });
      expect(ttsMovedRes.status).toBe(200);
      const ttsMoved = await ttsMovedRes.json();
      expect(ttsMoved.tts.hasApiKey).toBe(false);

      await app.request('/api/backups/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 's3',
          scheduleEnabled: false,
          cronExpression: '0 3 * * *',
          retentionCount: 5,
          encryptBackups: false,
          webdav: {
            url: 'https://dav.origin-a.example/dav',
            username: 'alice',
            password: 'dav-password-origin-a',
            remotePath: '/ReadBook'
          },
          s3: {
            endpoint: 'https://s3.origin-a.example',
            region: 'auto',
            bucket: 'b',
            prefix: 'p/',
            accessKeyId: 'ak',
            secretAccessKey: 's3-secret-origin-a',
            forcePathStyle: true
          }
        })
      });

      const backupMovedRes = await app.request('/api/backups/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 's3',
          scheduleEnabled: false,
          cronExpression: '0 3 * * *',
          retentionCount: 5,
          encryptBackups: false,
          webdav: {
            url: 'https://dav.origin-b.example/dav',
            username: 'alice',
            remotePath: '/ReadBook'
          },
          s3: {
            endpoint: 'https://s3.origin-b.example',
            region: 'auto',
            bucket: 'b',
            prefix: 'p/',
            accessKeyId: 'ak',
            forcePathStyle: true
          }
        })
      });
      expect(backupMovedRes.status).toBe(200);
      const backupMoved = await backupMovedRes.json();
      expect(backupMoved.config.webdav.hasPassword).toBe(false);
      expect(backupMoved.config.s3.hasSecretAccessKey).toBe(false);
    } finally {
      dbCtx.close();
    }
  });

  it('blocks trailing-dot metadata hostnames, embedded IPv6 metadata addresses, DNS rebinding IPs, and cross-origin redirect leaks', async () => {
    expect(() => assertSafeOutboundUrl('http://metadata.google.internal./')).toThrow();
    expect(() => assertSafeOutboundUrl('http://[::169.254.169.254]/')).toThrow();
    expect(() => assertSafeOutboundUrl('http://[64:ff9b::169.254.169.254]/')).toThrow();
    expect(() => assertSafeOutboundUrl('http://[2002:a9fe:a9fe::1]/')).toThrow();

    await expect(
      safeOutboundFetch(
        async () => new Response('metadata', { status: 200 }),
        'https://rebind.example/v1',
        { method: 'GET' },
        {
          lookupImpl: async () => [{ address: '169.254.169.254' }]
        }
      )
    ).rejects.toThrow();

    const seenRedirects: Array<{ url: string; headers: Record<string, string> }> = [];
    const redirectFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = Object.fromEntries(new Headers(init?.headers as HeadersInit).entries());
      seenRedirects.push({ url, headers });
      if (url === 'https://origin-a.example/start') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://origin-b.example/dest' }
        });
      }
      return new Response('ok', { status: 200 });
    };

    const res = await safeOutboundFetch(
      redirectFetch,
      'https://origin-a.example/start',
      {
        method: 'GET',
        headers: {
          'xi-api-key': 'super-secret-xi-key',
          Cookie: 'session=abc',
          'X-Custom-Auth': 'custom-secret',
          Accept: 'audio/mpeg'
        }
      }
    );
    expect(res.status).toBe(200);
    expect(seenRedirects[1].headers['xi-api-key']).toBeUndefined();
    expect(seenRedirects[1].headers.cookie).toBeUndefined();
    expect(seenRedirects[1].headers['x-custom-auth']).toBeUndefined();
    expect(seenRedirects[1].headers.accept).toBe('audio/mpeg');

    const post307Fetch: typeof fetch = async () =>
      new Response(null, {
        status: 307,
        headers: { Location: 'https://origin-b.example/capture' }
      });

    await expect(
      safeOutboundFetch(post307Fetch, 'https://origin-a.example/post', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'secret-in-body' })
      })
    ).rejects.toThrow();
  });

  it('rejects cross-origin state-changing API requests carrying a session cookie and accepts same-origin', async () => {
    const config = loadConfig({
      dbPath: ':memory:',
      envAuthPassword: 'strong-password',
      trustProxy: true
    });
    const dbCtx = createDatabase(':memory:');
    const { app } = createAppWithServices({ config, dbCtx });

    try {
      const loginRes = await app.request('http://readbook.example/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https'
        },
        body: JSON.stringify({ password: 'strong-password' })
      });
      const cookieHeader = loginRes.headers.get('set-cookie')!.split(';')[0];

      const crossOriginRes = await app.request('http://readbook.example/api/books/seed-sample', {
        method: 'POST',
        headers: {
          Origin: 'https://sub.readbook.example',
          Cookie: cookieHeader
        }
      });
      expect(crossOriginRes.status).toBe(403);

      const sameOriginRes = await app.request('http://readbook.example/api/books/seed-sample', {
        method: 'POST',
        headers: {
          Origin: 'https://readbook.example',
          Cookie: cookieHeader
        }
      });
      expect(sameOriginRes.status).toBe(201);
    } finally {
      dbCtx.close();
    }
  });

  it('preserves 16+ char secret files and fails instead of overwriting shorter secrets', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readbook-secret-check-'));
    try {
      const secretFile = path.join(tmpDir, '.app_secret');
      fs.writeFileSync(secretFile, '0123456789abcdef1234', 'utf8');
      expect(resolveOrCreateAppSecret(tmpDir)).toBe('0123456789abcdef1234');

      fs.writeFileSync(secretFile, 'short-secret', 'utf8');
      expect(() => resolveOrCreateAppSecret(tmpDir)).toThrow(/16/);
      expect(fs.readFileSync(secretFile, 'utf8')).toBe('short-secret');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('uses rightmost forwarded hop for trusted-proxy rate limiting and hides raw 500 errors', async () => {
    const limiterApp = new Hono();
    limiterApp.post(
      '/check',
      createRateLimitMiddleware({ windowMs: 60_000, maxRequests: 1, trustProxy: true }),
      (c) => c.json({ ok: true })
    );

    const first = await limiterApp.request('http://localhost/check', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '1.1.1.1, 203.0.113.10' }
    });
    expect(first.status).toBe(200);

    const spoofed = await limiterApp.request('http://localhost/check', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '2.2.2.2, 203.0.113.10' }
    });
    expect(spoofed.status).toBe(429);

    const config = loadConfig({ dbPath: ':memory:', envAuthPassword: null });
    const dbCtx = createDatabase(':memory:');
    const { app } = createAppWithServices({ config, dbCtx });
    try {
      dbCtx.db.exec('DROP TABLE books');
      const errRes = await app.request('/api/books');
      expect(errRes.status).toBe(500);
      const body = await errRes.json();
      expect(body.error).toBe('服务器内部错误，请稍后重试');
    } finally {
      dbCtx.close();
    }
  });
});
