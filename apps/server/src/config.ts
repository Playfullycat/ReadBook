import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workspaceRoot = path.resolve(__dirname, '../../..');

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
  version: string;
}

export function resolveOrCreateAppSecret(dataDir: string, explicitSecret?: string): string {
  const trimmed = explicitSecret?.trim();
  if (trimmed && trimmed.length >= 16) {
    return trimmed;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const secretFile = path.join(dataDir, '.app_secret');
  if (fs.existsSync(secretFile)) {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32) {
      return existing;
    }
  }

  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretFile, generated, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

export function loadConfig(overrides: Partial<{
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  appSecret: string;
  envAuthPassword: string | null;
}> = {}): ServerConfig {
  const port = overrides.port ?? Number(process.env.PORT || 8787);
  const host = overrides.host ?? (process.env.HOST || '0.0.0.0');
  const rawDataDir = overrides.dataDir ?? process.env.DATA_DIR ?? path.join(workspaceRoot, 'data');
  const dataDir = path.resolve(rawDataDir);
  const dbPath = overrides.dbPath ?? path.join(dataDir, 'readbook.db');
  const booksDir = path.join(dataDir, 'books');
  const backupsDir = path.join(dataDir, 'backups');
  const ttsCacheDir = path.join(dataDir, 'tts-cache');
  const webDistDir = path.resolve(process.env.WEB_DIST_DIR || path.join(workspaceRoot, 'apps/web/dist'));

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
    version: '0.1.0'
  };
}
