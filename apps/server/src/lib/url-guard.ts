import net from 'node:net';
import path from 'node:path';

export function isPathInsideDir(baseDir: string, candidatePath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(candidatePath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function resolveContainedPath(baseDir: string, ...segments: string[]): string | null {
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (!seg || seg.includes('\0') || seg.includes('\\')) {
      return null;
    }
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  return isPathInsideDir(resolvedBase, resolvedTarget) ? resolvedTarget : null;
}

export function isSameUrlOrigin(candidateUrl: string, savedUrl: string): boolean {
  const a = candidateUrl.trim();
  const b = savedUrl.trim();
  if (!a || !b) return false;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.protocol === ub.protocol && ua.host.toLowerCase() === ub.host.toLowerCase();
  } catch {
    return false;
  }
}

function isMetadataOrBlockedIp(ip: string, allowPrivateNetwork: boolean): boolean {
  const lower = ip.toLowerCase();
  const v4MappedMatch = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lower);
  const normalizedIp = v4MappedMatch ? v4MappedMatch[1] : lower;

  if (net.isIPv4(normalizedIp)) {
    const parts = normalizedIp.split('.').map((n) => Number(n));
    const [a, b] = parts;
    // 0.0.0.0/8, 169.254.0.0/16 (link-local + AWS/GCP/Azure IMDS), 100.100.100.200 (Alibaba Cloud IMDS)
    if (a === 0 || (a === 169 && b === 254) || normalizedIp === '100.100.100.200') {
      return true;
    }
    if (!allowPrivateNetwork) {
      if (
        a === 127 ||
        a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      ) {
        return true;
      }
    }
    return false;
  }

  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(normalizedIp);
  if (hexMapped) {
    const hi = Number.parseInt(hexMapped[1], 16);
    const lo = Number.parseInt(hexMapped[2], 16);
    const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isMetadataOrBlockedIp(dotted, allowPrivateNetwork);
  }

  if (net.isIPv6(normalizedIp)) {
    if (
      normalizedIp === '::' ||
      normalizedIp.startsWith('fe8') ||
      normalizedIp.startsWith('fe9') ||
      normalizedIp.startsWith('fea') ||
      normalizedIp.startsWith('feb') ||
      normalizedIp === 'fd00:ec2::254'
    ) {
      return true;
    }
    if (!allowPrivateNetwork) {
      if (
        normalizedIp === '::1' ||
        normalizedIp.startsWith('fc') ||
        normalizedIp.startsWith('fd')
      ) {
        return true;
      }
    }
  }

  return false;
}

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata',
  'instance-data'
]);

export function assertSafeOutboundUrl(
  rawUrl: string,
  options: { allowPrivateNetwork?: boolean } = {}
): URL {
  const allowPrivate = options.allowPrivateNetwork ?? true;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('接口 URL 格式无效');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 接口协议');
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || BLOCKED_METADATA_HOSTS.has(host)) {
    throw new Error('目标地址受安全策略限制，禁止访问元数据或内部保留主机');
  }

  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local'))) {
    throw new Error('当前安全策略禁止访问本地或内网地址');
  }

  if (isMetadataOrBlockedIp(host, allowPrivate)) {
    throw new Error('目标 IP 受安全策略限制，禁止访问云元数据或链路本地地址');
  }

  return parsed;
}

function toHeaderRecord(raw: HeadersInit | undefined): Record<string, string> {
  if (!raw) return {};
  if (raw instanceof Headers) {
    return Object.fromEntries(raw.entries());
  }
  if (Array.isArray(raw)) {
    return Object.fromEntries(raw);
  }
  return { ...raw };
}

export async function safeOutboundFetch(
  fetchImpl: typeof fetch,
  targetUrl: string,
  init: RequestInit,
  options: { allowPrivateNetwork?: boolean; maxRedirects?: number } = {}
): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? 3;
  let currentUrl = assertSafeOutboundUrl(targetUrl, options).toString();
  let currentHeaders = toHeaderRecord(init.headers as HeadersInit | undefined);
  let currentMethod = init.method ?? 'GET';
  let currentBody = init.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetchImpl(currentUrl, {
      ...init,
      method: currentMethod,
      headers: { ...currentHeaders },
      body: currentBody,
      redirect: 'manual'
    });

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location');
      if (!location || hop === maxRedirects) {
        return res;
      }
      const nextUrl = new URL(location, currentUrl).toString();
      assertSafeOutboundUrl(nextUrl, options);
      if (!isSameUrlOrigin(nextUrl, currentUrl)) {
        for (const key of Object.keys(currentHeaders)) {
          if (/^(authorization|x-api-key|api-key)$/i.test(key)) {
            delete currentHeaders[key];
          }
        }
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      currentUrl = nextUrl;
      continue;
    }

    return res;
  }

  throw new Error('上游接口重定向次数过多');
}
