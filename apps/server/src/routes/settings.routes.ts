import { Hono } from 'hono';
import {
  aiSettingsUpdateSchema,
  aiTestRequestSchema,
  passwordUpdateSchema,
  readerSettingsSchema,
  ttsSettingsUpdateSchema,
  vocabProfileSchema
} from '@readbook/shared';
import type { ServerConfig } from '../config.js';
import type { SettingsService } from '../services/settings.service.js';
import { testAiConnection } from '../lib/ai-client.js';
import {
  clearSessionCookie,
  createSessionToken,
  setSessionCookie
} from '../lib/auth.js';
import { isSameUrlOrigin } from '../lib/url-guard.js';

export function createSettingsRoutes(
  config: ServerConfig,
  settingsService: SettingsService,
  fetchImpl?: typeof fetch
): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    return c.json(settingsService.getPublicSettings());
  });

  app.put('/ai', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = aiSettingsUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'AI 配置参数无效' }, 400);
    }

    const updated = settingsService.updateAiSettings(parsed.data);
    return c.json(updated);
  });

  app.post('/test-ai', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = aiTestRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '测试参数无效' }, 400);
    }

    const runtime = settingsService.getAiRuntimeConfig();
    const baseUrl = (parsed.data.baseUrl || runtime.baseUrl).trim();
    const explicitKey =
      parsed.data.apiKey !== undefined && parsed.data.apiKey.trim().length > 0
        ? parsed.data.apiKey.trim()
        : undefined;
    const model =
      parsed.data.model ||
      (parsed.data.target === 'strong' ? runtime.strongModel : runtime.fastModel);

    if (
      parsed.data.baseUrl &&
      !explicitKey &&
      runtime.apiKey.length > 0 &&
      !isSameUrlOrigin(baseUrl, runtime.baseUrl)
    ) {
      return c.json(
        {
          ok: false,
          model,
          latencyMs: 0,
          error: '更换接口地址测试时，请重新输入对应的 API Key（或先保存新地址与密钥）'
        },
        400
      );
    }

    const apiKey = explicitKey ?? runtime.apiKey;

    const result = await testAiConnection({
      baseUrl,
      apiKey,
      model,
      timeoutMs: runtime.timeoutMs,
      allowPrivateNetwork: config.allowPrivateNetworkUrls,
      fetchImpl
    });

    return c.json(result, result.ok ? 200 : 502);
  });

  app.put('/tts', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ttsSettingsUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'TTS 配置参数无效' }, 400);
    }
    const updated = settingsService.updateTtsSettings(parsed.data);
    return c.json(updated);
  });

  app.put('/reader', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = readerSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '阅读设置参数无效' }, 400);
    }
    const updated = settingsService.updateReaderSettings(parsed.data);
    return c.json(updated);
  });

  app.put('/vocab-profile', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = vocabProfileSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '词汇画像参数无效' }, 400);
    }
    const updated = settingsService.updateVocabProfile(parsed.data);
    return c.json(updated);
  });

  app.put('/security/password', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = passwordUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '密码格式无效' }, 400);
    }

    try {
      settingsService.updateAccessPassword(parsed.data.currentPassword, parsed.data.newPassword);
      const auth = settingsService.getAuthState();
      if (auth.enabled && auth.verifier) {
        const token = createSessionToken(config.appSecret, auth.verifier);
        setSessionCookie(c, token, config);
      } else {
        clearSessionCookie(c, config);
      }
      return c.json(settingsService.getPublicSettings());
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '修改密码失败' }, 400);
    }
  });

  return app;
}
