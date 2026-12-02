import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { ServerConfig } from '../config.js';
import type { SettingsService } from '../services/settings.service.js';
import { SESSION_COOKIE_NAME, verifySessionToken } from '../lib/auth.js';

const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/logout'
]);

export function createAuthMiddleware(
  config: ServerConfig,
  settingsService: SettingsService
): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path;
    if (!path.startsWith('/api/') || PUBLIC_API_PATHS.has(path)) {
      return next();
    }

    const auth = settingsService.getAuthState();
    if (!auth.enabled || !auth.verifier) {
      return next();
    }

    const token = getCookie(c, SESSION_COOKIE_NAME);
    if (!verifySessionToken(token, config.appSecret, auth.verifier)) {
      return c.json({ error: '需要登录访问密码', code: 'UNAUTHORIZED' }, 401);
    }

    return next();
  };
}
