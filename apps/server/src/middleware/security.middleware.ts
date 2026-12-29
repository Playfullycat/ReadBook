import type { MiddlewareHandler } from 'hono';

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

export function createRateLimitMiddleware(options: {
  windowMs: number;
  maxRequests: number;
  maxBuckets?: number;
  trustProxy?: boolean;
  message?: string;
}): MiddlewareHandler {
  const buckets = new Map<string, RateBucket>();
  const maxBuckets = options.maxBuckets ?? 2000;

  return async (c, next) => {
    const socketIp = (
      c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
    )?.incoming?.socket?.remoteAddress;

    const forwardedParts = c.req
      .header('x-forwarded-for')
      ?.split(',')
      .map((part) => part.trim())
      .filter(Boolean);

    const ip = options.trustProxy
      ? c.req.header('cf-connecting-ip')?.trim() ||
        c.req.header('x-real-ip')?.trim() ||
        forwardedParts?.[forwardedParts.length - 1] ||
        socketIp ||
        'direct'
      : socketIp || 'direct';

    const now = Date.now();
    let existing = buckets.get(ip);
    if (existing && existing.resetAt <= now) {
      buckets.delete(ip);
      existing = undefined;
    }

    if (!existing) {
      if (buckets.size >= maxBuckets) {
        for (const [k, v] of buckets.entries()) {
          if (v.resetAt <= now) buckets.delete(k);
        }
        while (buckets.size >= maxBuckets) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }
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
