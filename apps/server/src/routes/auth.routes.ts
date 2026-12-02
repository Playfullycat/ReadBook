import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { loginRequestSchema, type AuthStatusResponse } from '@readbook/shared';
import type { ServerConfig } from '../config.js';
import type { SettingsService } from '../services/settings.service.js';
import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  verifySessionToken
} from '../lib/auth.js';

export function createAuthRoutes(
  config: ServerConfig,
  settingsService: SettingsService
): Hono {
  const app = new Hono();

  app.get('/status', (c) => {
    const auth = settingsService.getAuthState();
    let authenticated = true;

    if (auth.enabled && auth.verifier) {
      const token = getCookie(c, SESSION_COOKIE_NAME);
      authenticated = verifySessionToken(token, config.appSecret, auth.verifier);
    }

    const payload: AuthStatusResponse = {
      passwordEnabled: auth.enabled,
      authenticated,
      managedByEnv: auth.managedByEnv
    };
    return c.json(payload);
  });

  app.post('/login', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = loginRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '请求参数错误' }, 400);
    }

    const auth = settingsService.getAuthState();
    if (!auth.enabled || !auth.verifier) {
      return c.json({ ok: true, authenticated: true });
    }

    if (!settingsService.verifyAccessPassword(parsed.data.password)) {
      return c.json({ error: '访问密码错误' }, 401);
    }

    const token = createSessionToken(config.appSecret, auth.verifier);
    setCookie(c, SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 14
    });

    return c.json({ ok: true, authenticated: true });
  });

  app.post('/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  return app;
}
