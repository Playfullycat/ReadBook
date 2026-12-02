import type { MiddlewareHandler } from 'hono';

/**
 * Adds standard production HTTP security headers.
 */
export function securityHeadersMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'SAMEORIGIN');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  };
}

interface RateBucket {
  count: number;
  resetAt: number;
}

/**
 * Lightweight sliding-window in-memory rate limiter (used to protect login endpoint).
 */
export function createRateLimitMiddleware(options: {
  windowMs: number;
  maxRequests: number;
  message?: string;
}): MiddlewareHandler {
  const buckets = new Map<string, RateBucket>();

  return async (c, next) => {
    const ip =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
      c.req.header('x-real-ip') ||
      'local';

    const now = Date.now();
    // Periodically sweep expired entries to keep memory bounded
    if (buckets.size > 500) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAt <= now) buckets.delete(k);
      }
    }

    const existing = buckets.get(ip);
    if (!existing || existing.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + options.windowMs });
      return next();
    }

    if (existing.count >= options.maxRequests) {
      const retrySec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      c.header('Retry-After', String(retrySec));
      return c.json(
        {
          error: options.message || `请求过于频繁，请 ${retrySec} 秒后再试`
        },
        429
      );
    }

    existing.count += 1;
    return next();
  };
}
