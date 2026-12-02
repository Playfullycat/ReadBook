import type { BackupSettingsPublic } from './types.js';

export type BackupTargetType = 'local' | 'webdav' | 's3';

export interface BackupRecordItem {
  id: string;
  target: BackupTargetType;
  filename: string;
  sizeBytes: number;
  sha256: string;
  encrypted: boolean;
  status: 'success' | 'failed';
  errorMessage: string | null;
  createdAt: string;
}

export interface RemoteBackupFile {
  filename: string;
  sizeBytes: number;
  lastModified: string;
  encrypted: boolean;
}

export interface BackupStatusResponse {
  config: BackupSettingsPublic;
  schedulerActive: boolean;
  dbSizeBytes: number;
  booksFilesCount: number;
  records: BackupRecordItem[];
}

export interface RemoteTestResult {
  ok: boolean;
  provider: 'webdav' | 's3';
  message: string;
  remoteFilesCount?: number;
}

export interface BackupRestoreResult {
  ok: boolean;
  restoredBooksCount: number;
  restoredVocabCount: number;
  schemaVersion: number;
  rollbackFilename: string | null;
}
