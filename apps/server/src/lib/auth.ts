import crypto from 'node:crypto';

export const SESSION_COOKIE_NAME = 'readbook_session';
const SESSION_TTL_SEC = 60 * 60 * 24 * 14; // 14 days

interface SessionPayload {
  exp: number;
  fp: string;
}

export function computePasswordFingerprint(passwordVerifier: string): string {
  return crypto.createHash('sha256').update(passwordVerifier).digest('hex').slice(0, 16);
}

export function createSessionToken(appSecret: string, passwordVerifier: string): string {
  const payload: SessionPayload = {
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
    fp: computePasswordFingerprint(passwordVerifier)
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
    return parsed.fp === computePasswordFingerprint(passwordVerifier);
  } catch {
    return false;
  }
}
