import dns from 'node:dns';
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

function normalizeHostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
}

function effectivePort(url: URL): string {
  return url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '');
}

export function isSameUrlOrigin(candidateUrl: string, savedUrl: string): boolean {
  const a = candidateUrl.trim();
  const b = savedUrl.trim();
  if (!a || !b) return false;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return (
      ua.protocol === ub.protocol &&
      normalizeHostname(ua) === normalizeHostname(ub) &&
      effectivePort(ua) === effectivePort(ub)
    );
  } catch {
    return false;
  }
}

function hexPairToIpv4(hiHex: string, loHex: string): string {
  const hi = Number.parseInt(hiHex, 16);
  const lo = Number.parseInt(loHex, 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function extractEmbeddedIpv4(ip: string): string | null {
  const dotted =
    /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip) ??
    /^::(\d+\.\d+\.\d+\.\d+)$/i.exec(ip) ??
    /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (dotted) {
    return dotted[1];
  }

  const hex =
    /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip) ??
    /^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip) ??
    /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip) ??
    /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/i.exec(ip);
  if (hex) {
    return hexPairToIpv4(hex[1], hex[2]);
  }

  return null;
}

const ALIBABA_CLOUD_IMDS_IPV4 = '100.100.100.200';
const AWS_EC2_IMDS_IPV6 = 'fd00:ec2::254';

function isMetadataOrBlockedIp(ip: string, allowPrivateNetwork: boolean): boolean {
  const lower = ip.toLowerCase();
  const embeddedIpv4 = extractEmbeddedIpv4(lower);
  if (embeddedIpv4) {
    return isMetadataOrBlockedIp(embeddedIpv4, allowPrivateNetwork);
  }

  if (net.isIPv4(lower)) {
    const parts = lower.split('.').map((n) => Number(n));
    const [a, b] = parts;
    if (a === 0 || (a === 169 && b === 254) || lower === ALIBABA_CLOUD_IMDS_IPV4) {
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

  if (net.isIPv6(lower)) {
    if (
      lower === '::' ||
      lower.startsWith('fe8') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb') ||
      lower === AWS_EC2_IMDS_IPV6
    ) {
      return true;
    }
    if (!allowPrivateNetwork) {
      if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd')) {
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

const SAFE_CROSS_ORIGIN_HEADERS =
  /^(accept|accept-encoding|accept-language|content-type|user-agent)$/i;

export type OutboundLookupFn = (hostname: string) => Promise<Array<{ address: string }>>;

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

  const host = normalizeHostname(parsed);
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

async function assertResolvedHostSafe(
  parsed: URL,
  allowPrivate: boolean,
  lookupFn: OutboundLookupFn
): Promise<void> {
  const host = normalizeHostname(parsed);
  if (net.isIP(host) !== 0) {
    return;
  }
  const records = await lookupFn(host);
  for (const record of records) {
    if (isMetadataOrBlockedIp(record.address, allowPrivate)) {
      throw new Error('目标域名解析到了受安全策略限制的内部或元数据 IP');
    }
  }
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
  options: {
    allowPrivateNetwork?: boolean;
    maxRedirects?: number;
    lookupImpl?: OutboundLookupFn;
  } = {}
): Promise<Response> {
  const allowPrivate = options.allowPrivateNetwork ?? true;
  const maxRedirects = options.maxRedirects ?? 3;
  const lookupFn: OutboundLookupFn | null =
    options.lookupImpl ??
    (fetchImpl === globalThis.fetch
      ? (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true })
      : null);

  const initialParsed = assertSafeOutboundUrl(targetUrl, options);
  if (lookupFn) {
    await assertResolvedHostSafe(initialParsed, allowPrivate, lookupFn);
  }

  let currentUrl = initialParsed.toString();
  let currentHeaders = toHeaderRecord(init.headers as HeadersInit | undefined);
  let currentMethod = (init.method ?? 'GET').toUpperCase();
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
      await res.body?.cancel().catch(() => undefined);
      const nextUrl = new URL(location, currentUrl).toString();
      const nextParsed = assertSafeOutboundUrl(nextUrl, options);
      if (lookupFn) {
        await assertResolvedHostSafe(nextParsed, allowPrivate, lookupFn);
      }
      if (!isSameUrlOrigin(nextUrl, currentUrl)) {
        if (
          (res.status === 307 || res.status === 308) &&
          currentBody !== undefined &&
          currentMethod !== 'GET' &&
          currentMethod !== 'HEAD'
        ) {
          throw new Error('安全策略拒绝跨源 307/308 重定向转发请求体');
        }
        for (const key of Object.keys(currentHeaders)) {
          if (!SAFE_CROSS_ORIGIN_HEADERS.test(key)) {
            delete currentHeaders[key];
          }
        }
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
        currentBody = undefined;
        for (const key of Object.keys(currentHeaders)) {
          if (/^(content-type|content-length)$/i.test(key)) {
            delete currentHeaders[key];
          }
        }
      }
      currentUrl = nextUrl;
      continue;
    }

    return res;
  }

  throw new Error('上游接口重定向次数过多');
}
