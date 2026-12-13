import crypto from 'node:crypto';
import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import type { ServerConfig } from '../config.js';

export const SESSION_COOKIE_NAME = 'readbook_session';
export const SESSION_TTL_SEC = 60 * 60 * 24 * 14;

interface SessionPayload {
  exp: number;
  fp: string;
}

export function computePasswordFingerprint(appSecret: string, passwordVerifier: string): string {
  return crypto
    .createHmac('sha256', appSecret)
    .update(passwordVerifier, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

export function createSessionToken(appSecret: string, passwordVerifier: string): string {
  const payload: SessionPayload = {
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
    fp: computePasswordFingerprint(appSecret, passwordVerifier)
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', appSecret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifySessionToken(
  token: string | undefined,
  appSecret: string,
  passwordVerifier: string
): boolean {
  if (!token) return false;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return false;

  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', appSecret)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return false;
    }
    const expectedFp = Buffer.from(computePasswordFingerprint(appSecret, passwordVerifier), 'utf8');
    const actualFp = Buffer.from(String(parsed.fp || ''), 'utf8');
    return actualFp.length === expectedFp.length && crypto.timingSafeEqual(actualFp, expectedFp);
  } catch {
    return false;
  }
}

export function isHttpsRequest(c: Context, config: ServerConfig): boolean {
  try {
    if (new URL(c.req.url).protocol === 'https:') {
      return true;
    }
  } catch {}
  if (config.trustProxy) {
    const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    if (proto === 'https') return true;
  }
  return false;
}

export function setSessionCookie(c: Context, token: string, config: ServerConfig): void {
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttpsRequest(c, config),
    path: '/',
    maxAge: SESSION_TTL_SEC
  });
}

export function clearSessionCookie(c: Context, config: ServerConfig): void {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttpsRequest(c, config),
    path: '/'
  });
}
