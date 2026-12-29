import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { XMLParser } from 'fast-xml-parser';
import type { RemoteBackupFile, RemoteTestResult } from '@readbook/shared';
import { assertSafeOutboundUrl, safeOutboundFetch } from './url-guard.js';

export interface RemoteStorageAdapter {
  provider: 'webdav' | 's3';
  testConnection(): Promise<RemoteTestResult>;
  upload(filename: string, data: Buffer): Promise<void>;
  list(): Promise<RemoteBackupFile[]>;
  download(filename: string): Promise<Buffer>;
  delete(filename: string): Promise<void>;
}

export interface WebDavConfig {
  url: string;
  username: string;
  password: string;
  remotePath: string;
}

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

const BACKUP_FILE_PATTERN = /^readbook-backup-.*\.(?:zip|rdbak)$/i;
const MAX_DAV_LIST_BYTES = 10 * 1024 * 1024;
const MAX_REMOTE_BACKUP_BYTES = 250 * 1024 * 1024;

async function readWebStreamBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  overflowMessage: string
): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(overflowMessage);
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return Buffer.concat(chunks, total);
  } finally {
    reader.releaseLock();
  }
}

async function readResponseBytesBounded(
  res: Response,
  maxBytes: number,
  overflowMessage: string
): Promise<Buffer> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(overflowMessage);
    }
  }
  if (!res.body) {
    return Buffer.alloc(0);
  }
  return readWebStreamBounded(res.body, maxBytes, overflowMessage);
}

async function readS3BodyBounded(
  body: unknown,
  maxBytes: number,
  overflowMessage: string
): Promise<Buffer> {
  if (body && typeof body === 'object' && Symbol.asyncIterator in body) {
    const chunks: Buffer[] = [];
    let total = 0;
    const iter = body as AsyncIterable<Uint8Array | Buffer | string> & {
      destroy?: () => void;
    };
    for await (const chunk of iter) {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : typeof chunk === 'string'
          ? Buffer.from(chunk)
          : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      total += buf.byteLength;
      if (total > maxBytes) {
        iter.destroy?.();
        throw new Error(overflowMessage);
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks, total);
  }
  if (
    body &&
    typeof body === 'object' &&
    'transformToWebStream' in body &&
    typeof (body as { transformToWebStream: () => ReadableStream<Uint8Array> }).transformToWebStream ===
      'function'
  ) {
    const stream = (
      body as { transformToWebStream: () => ReadableStream<Uint8Array> }
    ).transformToWebStream();
    return readWebStreamBounded(stream, maxBytes, overflowMessage);
  }
  throw new Error('无法流式读取 S3 备份对象内容');
}

const davXmlParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: true
});

function toArray<T>(v: T | T[] | undefined | null): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function sanitizeDavSegment(seg: string): string {
  const trimmed = seg.trim();
  if (!trimmed) return '';
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new Error('远程备份路径包含非法跳转段');
  }
  return trimmed;
}

function assertBackupFilename(filename: string): string {
  const safeName = path.posix.basename(filename.trim());
  if (!BACKUP_FILE_PATTERN.test(safeName)) {
    throw new Error(`非法的备份文件名：${filename}`);
  }
  return safeName;
}

function joinDavUrl(baseUrl: string, ...segments: string[]): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const parts = segments
    .flatMap((seg) => seg.split('/'))
    .map(sanitizeDavSegment)
    .filter(Boolean)
    .map((p) => encodeURIComponent(p));
  return parts.length > 0 ? `${cleanBase}/${parts.join('/')}` : cleanBase;
}

export function createWebDavAdapter(
  cfg: WebDavConfig,
  fetchImpl: typeof fetch = fetch,
  allowPrivateNetwork = true
): RemoteStorageAdapter {
  if (!cfg.url.trim()) {
    throw new Error('请填写 WebDAV 服务器地址');
  }
  assertSafeOutboundUrl(cfg.url, { allowPrivateNetwork });

  const davFetch = (url: string, init: RequestInit) =>
    safeOutboundFetch(
      fetchImpl,
      url,
      {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(30000)
      },
      { allowPrivateNetwork }
    );

  const authHeader =
    cfg.username || cfg.password
      ? `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`, 'utf8').toString('base64')}`
      : undefined;

  const baseHeaders = (): Record<string, string> => {
    const h: Record<string, string> = {};
    if (authHeader) h.Authorization = authHeader;
    return h;
  };

  const folderSegments = cfg.remotePath
    .split('/')
    .map(sanitizeDavSegment)
    .filter(Boolean);

  const ensureDirectory = async (): Promise<void> => {
    let acc: string[] = [];
    for (const seg of folderSegments) {
      acc = [...acc, seg];
      const targetUrl = joinDavUrl(cfg.url, ...acc) + '/';
      const res = await davFetch(targetUrl, {
        method: 'MKCOL',
        headers: baseHeaders()
      });
      // 201 Created, 405 Already exists, 301/302 Redirect, 409 Conflict (already exists on some servers)
      if (![200, 201, 204, 301, 302, 405, 409].includes(res.status)) {
        if (res.status === 401 || res.status === 403) {
          throw new Error(`WebDAV 认证失败 (HTTP ${res.status})，请检查用户名与应用密码`);
        }
        throw new Error(`WebDAV 创建目录失败 (HTTP ${res.status})`);
      }
    }
  };

  const list = async (): Promise<RemoteBackupFile[]> => {
    const dirUrl = joinDavUrl(cfg.url, ...folderSegments) + '/';
    const res = await davFetch(dirUrl, {
      method: 'PROPFIND',
      headers: {
        ...baseHeaders(),
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8'
      },
      body: `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:displayname/>
    <D:getcontentlength/>
    <D:getlastmodified/>
  </D:prop>
</D:propfind>`
    });

    if (res.status === 404) {
      return [];
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV 认证失败 (HTTP ${res.status})，请检查用户名与密码`);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV 列举目录失败 (HTTP ${res.status})`);
    }

    const xml = (
      await readResponseBytesBounded(
        res,
        MAX_DAV_LIST_BYTES,
        'WebDAV 目录响应体积超出安全上限 (10MB)'
      )
    ).toString('utf8');
    const parsed = davXmlParser.parse(xml) as Record<string, unknown>;
    const multistatus = parsed.multistatus as Record<string, unknown> | undefined;
    const responses = toArray(multistatus?.response) as Array<Record<string, unknown>>;

    const files: RemoteBackupFile[] = [];
    for (const item of responses) {
      const hrefRaw = String(item.href ?? '').trim();
      let decodedHref = hrefRaw;
      try {
        decodedHref = decodeURIComponent(hrefRaw);
      } catch {
        decodedHref = hrefRaw;
      }
      decodedHref = decodedHref.replace(/\/+$/, '');
      const filename = path.posix.basename(decodedHref);
      if (!BACKUP_FILE_PATTERN.test(filename)) continue;

      const propstat = toArray(item.propstat)[0] as Record<string, unknown> | undefined;
      const prop = (propstat?.prop as Record<string, unknown> | undefined) ?? {};
      const sizeBytes = Number(prop.getcontentlength ?? 0) || 0;
      const lastModifiedRaw = String(prop.getlastmodified ?? '');
      const parsedDate = lastModifiedRaw ? new Date(lastModifiedRaw) : null;

      files.push({
        filename,
        sizeBytes,
        lastModified:
          parsedDate && Number.isFinite(parsedDate.getTime())
            ? parsedDate.toISOString()
            : new Date().toISOString(),
        encrypted: filename.toLowerCase().endsWith('.rdbak')
      });
    }

    return files.sort((a, b) => b.filename.localeCompare(a.filename));
  };

  return {
    provider: 'webdav',
    async testConnection(): Promise<RemoteTestResult> {
      try {
        await ensureDirectory();
        const files = await list();
        return {
          ok: true,
          provider: 'webdav',
          message: `WebDAV 连接成功，远程目录共找到 ${files.length} 份 ReadBook 备份`,
          remoteFilesCount: files.length
        };
      } catch (err) {
        return {
          ok: false,
          provider: 'webdav',
          message: err instanceof Error ? err.message : String(err)
        };
      }
    },
    async upload(filename: string, data: Buffer): Promise<void> {
      const safeName = assertBackupFilename(filename);
      await ensureDirectory();
      const targetUrl = joinDavUrl(cfg.url, ...folderSegments, safeName);
      const res = await davFetch(targetUrl, {
        method: 'PUT',
        headers: {
          ...baseHeaders(),
          'Content-Type': 'application/octet-stream'
        },
        body: new Uint8Array(data)
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`WebDAV 上传备份失败 (HTTP ${res.status})`);
      }
    },
    list,
    async download(filename: string): Promise<Buffer> {
      const safeName = assertBackupFilename(filename);
      const targetUrl = joinDavUrl(cfg.url, ...folderSegments, safeName);
      const res = await davFetch(targetUrl, {
        method: 'GET',
        headers: baseHeaders()
      });
      if (!res.ok) {
        throw new Error(`WebDAV 下载备份失败 (HTTP ${res.status})`);
      }
      return readResponseBytesBounded(
        res,
        MAX_REMOTE_BACKUP_BYTES,
        'WebDAV 备份文件体积超出安全上限 (250MB)'
      );
    },
    async delete(filename: string): Promise<void> {
      const safeName = assertBackupFilename(filename);
      const targetUrl = joinDavUrl(cfg.url, ...folderSegments, safeName);
      const res = await davFetch(targetUrl, {
        method: 'DELETE',
        headers: baseHeaders()
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`WebDAV 删除远程备份失败 (HTTP ${res.status})`);
      }
    }
  };
}

export function createS3Adapter(cfg: S3Config, allowPrivateNetwork = true): RemoteStorageAdapter {
  if (!cfg.bucket.trim() || !cfg.accessKeyId.trim() || !cfg.secretAccessKey.trim()) {
    throw new Error('请填写完整的 S3 Bucket、Access Key ID 与 Secret Access Key');
  }
  if (cfg.endpoint.trim()) {
    assertSafeOutboundUrl(cfg.endpoint.trim(), { allowPrivateNetwork });
  }

  const normalizedPrefix = cfg.prefix
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  const keyPrefix = normalizedPrefix ? `${normalizedPrefix}/` : '';

  const client = new S3Client({
    region: cfg.region.trim() || 'auto',
    endpoint: cfg.endpoint.trim() || undefined,
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId.trim(),
      secretAccessKey: cfg.secretAccessKey.trim()
    }
  });

  const list = async (): Promise<RemoteBackupFile[]> => {
    const files: RemoteBackupFile[] = [];
    let continuationToken: string | undefined;

    do {
      const out = await client.send(
        new ListObjectsV2Command({
          Bucket: cfg.bucket.trim(),
          Prefix: keyPrefix,
          ContinuationToken: continuationToken
        })
      );
      for (const obj of out.Contents ?? []) {
        const key = obj.Key ?? '';
        const filename = path.posix.basename(key);
        if (!BACKUP_FILE_PATTERN.test(filename)) continue;
        files.push({
          filename,
          sizeBytes: Number(obj.Size ?? 0),
          lastModified: obj.LastModified ? obj.LastModified.toISOString() : new Date().toISOString(),
          encrypted: filename.toLowerCase().endsWith('.rdbak')
        });
      }
      continuationToken = out.IsTruncated ? out.NextContinuationToken : undefined;
    } while (continuationToken);

    return files.sort((a, b) => b.filename.localeCompare(a.filename));
  };

  return {
    provider: 's3',
    async testConnection(): Promise<RemoteTestResult> {
      try {
        const files = await list();
        return {
          ok: true,
          provider: 's3',
          message: `S3 存储桶连接成功，共找到 ${files.length} 份 ReadBook 备份`,
          remoteFilesCount: files.length
        };
      } catch (err) {
        return {
          ok: false,
          provider: 's3',
          message: err instanceof Error ? err.message : String(err)
        };
      }
    },
    async upload(filename: string, data: Buffer): Promise<void> {
      const safeName = assertBackupFilename(filename);
      await client.send(
        new PutObjectCommand({
          Bucket: cfg.bucket.trim(),
          Key: `${keyPrefix}${safeName}`,
          Body: data,
          ContentType: 'application/octet-stream'
        })
      );
    },
    list,
    async download(filename: string): Promise<Buffer> {
      const safeName = assertBackupFilename(filename);
      const out = await client.send(
        new GetObjectCommand({
          Bucket: cfg.bucket.trim(),
          Key: `${keyPrefix}${safeName}`
        })
      );
      if (typeof out.ContentLength === 'number' && out.ContentLength > MAX_REMOTE_BACKUP_BYTES) {
        if (out.Body && typeof out.Body === 'object' && 'destroy' in out.Body) {
          (out.Body as { destroy?: () => void }).destroy?.();
        }
        throw new Error('S3 备份文件体积超出安全上限 (250MB)');
      }
      if (!out.Body) {
        throw new Error('S3 返回的备份对象为空');
      }
      return readS3BodyBounded(
        out.Body,
        MAX_REMOTE_BACKUP_BYTES,
        'S3 备份文件体积超出安全上限 (250MB)'
      );
    },
    async delete(filename: string): Promise<void> {
      const safeName = assertBackupFilename(filename);
      await client.send(
        new DeleteObjectCommand({
          Bucket: cfg.bucket.trim(),
          Key: `${keyPrefix}${safeName}`
        })
      );
    }
  };
}
