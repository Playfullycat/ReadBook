import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workspaceRoot = path.resolve(__dirname, '../../..');

function readWorkspaceVersion(): string {
  try {
    const raw = fs.readFileSync(path.join(workspaceRoot, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {}
  return '0.2.0';
}

const WORKSPACE_VERSION = readWorkspaceVersion();

export interface ServerConfig {
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  booksDir: string;
  backupsDir: string;
  ttsCacheDir: string;
  webDistDir: string;
  appSecret: string;
  envAuthPassword: string | null;
  trustProxy: boolean;
  allowedOrigins: string[];
  allowPrivateNetworkUrls: boolean;
  version: string;
}

function parseBoolEnv(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return defaultValue;
}

export function resolveOrCreateAppSecret(dataDir: string, explicitSecret?: string): string {
  const trimmed = explicitSecret?.trim();
  if (trimmed && trimmed.length > 0) {
    if (trimmed.length < 16) {
      throw new Error('环境变量 APP_SECRET 长度至少需要 16 个字符');
    }
    return trimmed;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const secretFile = path.join(dataDir, '.app_secret');
  if (fs.existsSync(secretFile)) {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 16) {
      return existing;
    }
    if (existing.length > 0) {
      throw new Error(`密钥文件 ${secretFile} 内容长度不足 16 个字符，拒绝自动覆盖以防已有加密数据失效`);
    }
  }

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(secretFile, generated, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return generated;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      const concurrent = fs.readFileSync(secretFile, 'utf8').trim();
      if (concurrent.length >= 16) return concurrent;
      if (concurrent.length > 0) {
        throw new Error(`密钥文件 ${secretFile} 内容长度不足 16 个字符，拒绝自动覆盖以防已有加密数据失效`);
      }
    }
    const tmpSecret = `${secretFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmpSecret, generated, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpSecret, secretFile);
    return generated;
  }
}

export function loadConfig(overrides: Partial<{
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  webDistDir: string;
  appSecret: string;
  envAuthPassword: string | null;
  trustProxy: boolean;
  allowedOrigins: string[];
  allowPrivateNetworkUrls: boolean;
}> = {}): ServerConfig {
  const port = overrides.port ?? Number(process.env.PORT || 8787);
  const host = overrides.host ?? (process.env.HOST || '0.0.0.0');
  const rawDataDir = overrides.dataDir ?? process.env.DATA_DIR ?? path.join(workspaceRoot, 'data');
  const dataDir = path.resolve(rawDataDir);
  const dbPath = overrides.dbPath ?? path.join(dataDir, 'readbook.db');
  const booksDir = path.join(dataDir, 'books');
  const backupsDir = path.join(dataDir, 'backups');
  const ttsCacheDir = path.join(dataDir, 'tts-cache');
  const webDistDir = path.resolve(
    overrides.webDistDir ?? process.env.WEB_DIST_DIR ?? path.join(workspaceRoot, 'apps/web/dist')
  );

  if (dbPath !== ':memory:') {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(booksDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.mkdirSync(ttsCacheDir, { recursive: true });
  }

  const appSecret =
    overrides.appSecret ??
    (dbPath === ':memory:'
      ? crypto.randomBytes(32).toString('hex')
      : resolveOrCreateAppSecret(dataDir, process.env.APP_SECRET));

  const envAuthRaw =
    overrides.envAuthPassword !== undefined ? overrides.envAuthPassword : process.env.AUTH_PASSWORD;
  const envAuthPassword = envAuthRaw && envAuthRaw.trim().length > 0 ? envAuthRaw.trim() : null;

  const trustProxy = overrides.trustProxy ?? parseBoolEnv(process.env.TRUST_PROXY, false);
  const allowedOrigins =
    overrides.allowedOrigins ??
    (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  const allowPrivateNetworkUrls =
    overrides.allowPrivateNetworkUrls ??
    parseBoolEnv(process.env.ALLOW_PRIVATE_NETWORK_URLS, true);

  return {
    port,
    host,
    dataDir,
    dbPath,
    booksDir,
    backupsDir,
    ttsCacheDir,
    webDistDir,
    appSecret,
    envAuthPassword,
    trustProxy,
    allowedOrigins,
    allowPrivateNetworkUrls,
    version: WORKSPACE_VERSION
  };
}
