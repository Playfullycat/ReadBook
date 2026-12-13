import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createApp } from '../app.js';

function createTestEnv(fetchImpl?: typeof fetch) {
  const config = loadConfig({
    dbPath: ':memory:',
    envAuthPassword: null
  });
  const dbCtx = createDatabase(':memory:');
  const app = createApp({ config, dbCtx, fetchImpl });
  return { config, dbCtx, app };
}

describe('Core Stage 1 APIs', () => {
  it('returns healthy status and SQLite metadata on GET /api/health', async () => {
    const { app, dbCtx } = createTestEnv();
    try {
      const res = await app.request('/api/health');
      expect(res.status).toBe(200);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      const data = await res.json();
      expect(data.status).toBe('ok');
      expect(data.database.ready).toBe(true);
      expect(data.database.schemaVersion).toBe(1);
    } finally {
      dbCtx.close();
    }
  });

  it('encrypts AI API key in SQLite and never leaks plaintext via GET /api/settings', async () => {
    const { app, dbCtx } = createTestEnv();
    try {
      const putRes = await app.request('/api/settings/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-test-secret-987654321',
          fastModel: 'deepseek-chat',
          strongModel: 'deepseek-reasoner',
          timeoutMs: 30000,
          concurrency: 4
        })
      });
      expect(putRes.status).toBe(200);
      const updated = await putRes.json();
      expect(updated.ai.hasApiKey).toBe(true);
      expect(updated.ai.apiKeyMasked).toBe('sk-t••••4321');
      expect(JSON.stringify(updated)).not.toContain('sk-test-secret-987654321');

      // Verify encrypted at rest in SQLite
      const rawRow = dbCtx.db
        .prepare("SELECT value, encrypted FROM settings WHERE key = 'ai.apiKey'")
        .get() as { value: string; encrypted: number };
      expect(rawRow.encrypted).toBe(1);
      expect(rawRow.value).toMatch(/^v1:/);
      expect(rawRow.value).not.toContain('sk-test-secret-987654321');
    } finally {
      dbCtx.close();
    }
  });

  it('tests AI connectivity via POST /api/settings/test-ai', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      expect(String(input)).toBe('https://api.example.com/v1/chat/completions');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer sk-live-abc123');
      return new Response(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: 'OK - meeting group' } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const { app, dbCtx } = createTestEnv(mockFetch);
    try {
      const res = await app.request('/api/settings/test-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-live-abc123',
          model: 'gpt-4o-mini'
        })
      });
      expect(res.status).toBe(200);
      const result = await res.json();
      expect(result.ok).toBe(true);
      expect(result.replyPreview).toContain('meeting group');
    } finally {
      dbCtx.close();
    }
  });

  it('persists reader preferences and vocab profile', async () => {
    const { app, dbCtx } = createTestEnv();
    try {
      const readerRes = await app.request('/api/settings/reader', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          theme: 'dark',
          fontFamily: 'serif',
          fontSize: 21,
          lineHeight: 1.9,
          maxWidth: 800,
          chunkDelimiterStyle: 'pipe',
          showChunkDelimiters: true,
          showChunkGloss: true,
          promptPreReadingWorkout: false,
          speechRate: 1.0
        })
      });
      expect(readerRes.status).toBe(200);

      const vocabRes = await app.request('/api/settings/vocab-profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cefrLevel: 'B2',
          vocabSize: 6000,
          targetUnknownRatio: 3.5,
          includeReviewPhrases: true
        })
      });
      expect(vocabRes.status).toBe(200);

      const settingsRes = await app.request('/api/settings');
      const settings = await settingsRes.json();
      expect(settings.reader.theme).toBe('dark');
      expect(settings.reader.chunkDelimiterStyle).toBe('pipe');
      expect(settings.vocabProfile.cefrLevel).toBe('B2');
      expect(settings.vocabProfile.vocabSize).toBe(6000);
    } finally {
      dbCtx.close();
    }
  });

  it('enforces single-user password protection and cookie login when enabled', async () => {
    const { app, dbCtx } = createTestEnv();
    try {
      // Enable password
      const enableRes = await app.request('/api/settings/security/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: 'readbook-pass' })
      });
      expect(enableRes.status).toBe(200);

      // Unauthenticated request to /api/settings should now be rejected
      const unauthRes = await app.request('/api/settings');
      expect(unauthRes.status).toBe(401);

      // /api/health stays public
      const healthRes = await app.request('/api/health');
      expect(healthRes.status).toBe(200);

      // Wrong password rejected
      const badLogin = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong' })
      });
      expect(badLogin.status).toBe(401);

      // Correct password issues session cookie
      const goodLogin = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'readbook-pass' })
      });
      expect(goodLogin.status).toBe(200);
      const setCookieHeader = goodLogin.headers.get('set-cookie');
      expect(setCookieHeader).toContain('readbook_session=');
      const cookiePair = setCookieHeader!.split(';')[0];

      // Authenticated request succeeds
      const authedRes = await app.request('/api/settings', {
        headers: { Cookie: cookiePair }
      });
      expect(authedRes.status).toBe(200);

      // Disable password
      const disableRes = await app.request('/api/settings/security/password', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookiePair
        },
        body: JSON.stringify({
          currentPassword: 'readbook-pass',
          newPassword: null
        })
      });
      expect(disableRes.status).toBe(200);

      const openRes = await app.request('/api/settings');
      expect(openRes.status).toBe(200);
    } finally {
      dbCtx.close();
    }
  });

  it('serves PWA manifest.webmanifest and sw.js with strict MIME and no-cache headers', async () => {
    const webPublicDir = path.resolve(import.meta.dirname, '../../../web/public');
    const config = loadConfig({
      dbPath: ':memory:',
      envAuthPassword: 'secret-password',
      webDistDir: webPublicDir
    });
    const dbCtx = createDatabase(':memory:');
    const app = createApp({ config, dbCtx });

    try {
      const manifestRes = await app.request('/manifest.webmanifest');
      expect(manifestRes.status).toBe(200);
      expect(manifestRes.headers.get('content-type')).toContain('application/manifest+json');
      expect(manifestRes.headers.get('cache-control')).toBe('no-cache');
      const manifest = await manifestRes.json();
      expect(manifest.short_name).toBe('ReadBook');
      expect(manifest.display).toBe('standalone');

      const swRes = await app.request('/sw.js');
      expect(swRes.status).toBe(200);
      expect(swRes.headers.get('content-type')).toContain('application/javascript');
      expect(swRes.headers.get('cache-control')).toBe('no-cache');
      expect(swRes.headers.get('service-worker-allowed')).toBe('/');
      const swText = await swRes.text();
      expect(swText).toContain('readbook-shell-v2');

      // Missing hashed /assets/* chunks after an upgrade must return 404, never SPA index.html
      const missingAssetRes = await app.request('/assets/old-chunk-deadbeef.js');
      expect(missingAssetRes.status).toBe(404);
    } finally {
      dbCtx.close();
    }
  });
});
