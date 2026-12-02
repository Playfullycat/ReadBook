import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cron, { type ScheduledTask } from 'node-cron';
import type {
  BackupConfigUpdateInput,
  BackupRecordItem,
  BackupRestoreResult,
  BackupSettingsPublic,
  BackupStatusResponse,
  BackupTargetType,
  RemoteBackupFile,
  RemoteTestResult
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import type { ServerConfig } from '../config.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import {
  countBookFiles,
  createBackupArchive,
  inspectAndExtractBackupArchive
} from '../lib/backup-archive.js';
import {
  createS3Adapter,
  createWebDavAdapter,
  type RemoteStorageAdapter
} from '../lib/remote-storage.js';

interface StoredBackupConfig {
  provider: 'none' | 'webdav' | 's3';
  scheduleEnabled: boolean;
  cronExpression: string;
  retentionCount: number;
  encryptBackups: boolean;
  webdav: {
    url: string;
    username: string;
    remotePath: string;
  };
  s3: {
    endpoint: string;
    region: string;
    bucket: string;
    prefix: string;
    accessKeyId: string;
    forcePathStyle: boolean;
  };
}

interface BackupRuntimeConfig extends StoredBackupConfig {
  encryptionPassword: string;
  webdavPassword: string;
  s3SecretAccessKey: string;
}

const DEFAULT_STORED_BACKUP: StoredBackupConfig = {
  provider: 'none',
  scheduleEnabled: false,
  cronExpression: '0 3 * * *',
  retentionCount: 7,
  encryptBackups: false,
  webdav: {
    url: '',
    username: '',
    remotePath: '/ReadBookBackups'
  },
  s3: {
    endpoint: '',
    region: 'auto',
    bucket: '',
    prefix: 'readbook-backups/',
    accessKeyId: '',
    forcePathStyle: true
  }
};

export class BackupService {
  private scheduledTask: ScheduledTask | null = null;
  private isRestoring = false;

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly config: ServerConfig,
    private readonly fetchImpl?: typeof fetch
  ) {}

  private getRawSetting(key: string): { value: string; encrypted: number } | undefined {
    return this.dbCtx.db
      .prepare('SELECT value, encrypted FROM settings WHERE key = ?')
      .get(key) as { value: string; encrypted: number } | undefined;
  }

  private setRawSetting(key: string, value: string, encrypted = false): void {
    const stored = encrypted ? encryptSecret(value, this.config.appSecret) : value;
    this.dbCtx.db
      .prepare(
        `INSERT INTO settings (key, value, encrypted, updated_at)
         VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           encrypted = excluded.encrypted,
           updated_at = datetime('now')`
      )
      .run(key, stored, encrypted ? 1 : 0);
  }

  private deleteRawSetting(key: string): void {
    this.dbCtx.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  private getSecret(key: string): string {
    const row = this.getRawSetting(key);
    if (!row || !row.value) return '';
    try {
      return row.encrypted ? decryptSecret(row.value, this.config.appSecret) : row.value;
    } catch {
      return '';
    }
  }

  getRuntimeConfig(): BackupRuntimeConfig {
    const row = this.getRawSetting('backup.config');
    let parsed: Partial<StoredBackupConfig> = {};
    if (row) {
      try {
        parsed = JSON.parse(row.value) as Partial<StoredBackupConfig>;
      } catch {
        parsed = {};
      }
    }

    return {
      provider: parsed.provider ?? DEFAULT_STORED_BACKUP.provider,
      scheduleEnabled: parsed.scheduleEnabled ?? DEFAULT_STORED_BACKUP.scheduleEnabled,
      cronExpression: parsed.cronExpression ?? DEFAULT_STORED_BACKUP.cronExpression,
      retentionCount: parsed.retentionCount ?? DEFAULT_STORED_BACKUP.retentionCount,
      encryptBackups: parsed.encryptBackups ?? DEFAULT_STORED_BACKUP.encryptBackups,
      webdav: {
        ...DEFAULT_STORED_BACKUP.webdav,
        ...(parsed.webdav ?? {})
      },
      s3: {
        ...DEFAULT_STORED_BACKUP.s3,
        ...(parsed.s3 ?? {})
      },
      encryptionPassword: this.getSecret('backup.encryptionPassword'),
      webdavPassword: this.getSecret('backup.webdavPassword'),
      s3SecretAccessKey: this.getSecret('backup.s3SecretAccessKey')
    };
  }

  getPublicConfig(): BackupSettingsPublic {
    const rt = this.getRuntimeConfig();
    return {
      provider: rt.provider,
      scheduleEnabled: rt.scheduleEnabled,
      cronExpression: rt.cronExpression,
      retentionCount: rt.retentionCount,
      encryptBackups: rt.encryptBackups,
      hasEncryptionPassword: rt.encryptionPassword.length > 0,
      webdav: {
        url: rt.webdav.url,
        username: rt.webdav.username,
        hasPassword: rt.webdavPassword.length > 0,
        remotePath: rt.webdav.remotePath
      },
      s3: {
        endpoint: rt.s3.endpoint,
        region: rt.s3.region,
        bucket: rt.s3.bucket,
        prefix: rt.s3.prefix,
        accessKeyId: rt.s3.accessKeyId,
        hasSecretAccessKey: rt.s3SecretAccessKey.length > 0,
        forcePathStyle: rt.s3.forcePathStyle
      }
    };
  }

  updateConfig(input: BackupConfigUpdateInput): BackupSettingsPublic {
    if (input.scheduleEnabled && !cron.validate(input.cronExpression)) {
      throw new Error(`无效的 Cron 定时表达式：${input.cronExpression}`);
    }

    const stored: StoredBackupConfig = {
      provider: input.provider,
      scheduleEnabled: input.scheduleEnabled,
      cronExpression: input.cronExpression,
      retentionCount: input.retentionCount,
      encryptBackups: input.encryptBackups,
      webdav: {
        url: input.webdav.url,
        username: input.webdav.username,
        remotePath: input.webdav.remotePath || '/ReadBookBackups'
      },
      s3: {
        endpoint: input.s3.endpoint,
        region: input.s3.region || 'auto',
        bucket: input.s3.bucket,
        prefix: input.s3.prefix || 'readbook-backups/',
        accessKeyId: input.s3.accessKeyId,
        forcePathStyle: input.s3.forcePathStyle
      }
    };

    this.setRawSetting('backup.config', JSON.stringify(stored), false);

    if (input.clearEncryptionPassword) {
      this.deleteRawSetting('backup.encryptionPassword');
    } else if (input.encryptionPassword && input.encryptionPassword.trim().length > 0) {
      this.setRawSetting('backup.encryptionPassword', input.encryptionPassword.trim(), true);
    }

    if (input.webdav.clearPassword) {
      this.deleteRawSetting('backup.webdavPassword');
    } else if (input.webdav.password && input.webdav.password.trim().length > 0) {
      this.setRawSetting('backup.webdavPassword', input.webdav.password.trim(), true);
    }

    if (input.s3.clearSecretAccessKey) {
      this.deleteRawSetting('backup.s3SecretAccessKey');
    } else if (input.s3.secretAccessKey && input.s3.secretAccessKey.trim().length > 0) {
      this.setRawSetting('backup.s3SecretAccessKey', input.s3.secretAccessKey.trim(), true);
    }

    this.reloadScheduler();
    return this.getPublicConfig();
  }

  reloadScheduler(): void {
    this.stopScheduler();
    const rt = this.getRuntimeConfig();
    if (!rt.scheduleEnabled || rt.provider === 'none') {
      return;
    }
    if (!cron.validate(rt.cronExpression)) {
      return;
    }

    this.scheduledTask = cron.schedule(rt.cronExpression, () => {
      void this.runRemoteBackup().catch((err) => {
        console.error('[ReadBook Scheduled Backup Failed]', err);
      });
    });
  }

  stopScheduler(): void {
    if (this.scheduledTask) {
      this.scheduledTask.stop();
      this.scheduledTask = null;
    }
  }

  private buildAdapterFromRuntime(rt: BackupRuntimeConfig): RemoteStorageAdapter {
    if (rt.provider === 'webdav') {
      return createWebDavAdapter(
        {
          url: rt.webdav.url,
          username: rt.webdav.username,
          password: rt.webdavPassword,
          remotePath: rt.webdav.remotePath
        },
        this.fetchImpl
      );
    }
    if (rt.provider === 's3') {
      return createS3Adapter({
        endpoint: rt.s3.endpoint,
        region: rt.s3.region,
        bucket: rt.s3.bucket,
        prefix: rt.s3.prefix,
        accessKeyId: rt.s3.accessKeyId,
        secretAccessKey: rt.s3SecretAccessKey,
        forcePathStyle: rt.s3.forcePathStyle
      });
    }
    throw new Error('请先选择并配置 WebDAV 或 S3 兼容远程存储');
  }

  private recordAudit(entry: {
    target: BackupTargetType;
    filename: string;
    sizeBytes: number;
    sha256: string;
    encrypted: boolean;
    status: 'success' | 'failed';
    errorMessage?: string | null;
  }): BackupRecordItem {
    const id = crypto.randomUUID();
    this.dbCtx.db
      .prepare(
        `INSERT INTO backup_records (
           id, target, filename, size_bytes, sha256, encrypted, status, error_message
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        entry.target,
        entry.filename,
        entry.sizeBytes,
        entry.sha256,
        entry.encrypted ? 1 : 0,
        entry.status,
        entry.errorMessage ?? null
      );

    return {
      id,
      target: entry.target,
      filename: entry.filename,
      sizeBytes: entry.sizeBytes,
      sha256: entry.sha256,
      encrypted: entry.encrypted,
      status: entry.status,
      errorMessage: entry.errorMessage ?? null,
      createdAt: new Date().toISOString()
    };
  }

  listRecords(limit = 30): BackupRecordItem[] {
    const rows = this.dbCtx.db
      .prepare('SELECT * FROM backup_records ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<{
      id: string;
      target: BackupTargetType;
      filename: string;
      size_bytes: number;
      sha256: string;
      encrypted: number;
      status: 'success' | 'failed';
      error_message: string | null;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      target: r.target,
      filename: r.filename,
      sizeBytes: Number(r.size_bytes),
      sha256: r.sha256,
      encrypted: Number(r.encrypted) === 1,
      status: r.status,
      errorMessage: r.error_message,
      createdAt: r.created_at
    }));
  }

  getStatus(): BackupStatusResponse {
    let dbSizeBytes = 0;
    if (this.config.dbPath !== ':memory:' && fs.existsSync(this.config.dbPath)) {
      dbSizeBytes = fs.statSync(this.config.dbPath).size;
    }

    const booksFilesCount =
      this.config.dbPath !== ':memory:' ? countBookFiles(this.config.booksDir) : 0;

    return {
      config: this.getPublicConfig(),
      schedulerActive: this.scheduledTask !== null,
      dbSizeBytes,
      booksFilesCount,
      records: this.listRecords(25)
    };
  }

  async exportLocalBackup(encryptionPassword?: string): Promise<{
    filename: string;
    buffer: Buffer;
    sha256: string;
    encrypted: boolean;
  }> {
    const archive = await createBackupArchive({
      dbCtx: this.dbCtx,
      config: this.config,
      encryptionPassword
    });

    this.recordAudit({
      target: 'local',
      filename: archive.filename,
      sizeBytes: archive.buffer.length,
      sha256: archive.sha256,
      encrypted: archive.encrypted,
      status: 'success'
    });

    return {
      filename: archive.filename,
      buffer: archive.buffer,
      sha256: archive.sha256,
      encrypted: archive.encrypted
    };
  }

  async restoreFromBuffer(
    rawBuffer: Buffer,
    decryptionPassword?: string
  ): Promise<BackupRestoreResult> {
    if (this.config.dbPath === ':memory:') {
      throw new Error('内存数据库模式不支持原地文件恢复');
    }
    if (this.isRestoring) {
      throw new Error('当前正在执行恢复操作，请稍候');
    }

    this.isRestoring = true;
    let rollbackPath: string | null = null;
    let rollbackFilename: string | null = null;

    try {
      const rt = this.getRuntimeConfig();
      const effectivePassword =
        decryptionPassword && decryptionPassword.trim().length > 0
          ? decryptionPassword.trim()
          : rt.encryptionPassword;

      // Step 1: Decrypt & rigorously validate BEFORE touching live database
      const extracted = await inspectAndExtractBackupArchive(rawBuffer, effectivePassword);

      // Step 2: Create local safety rollback snapshot first
      fs.mkdirSync(this.config.backupsDir, { recursive: true });
      const rollbackArchive = await createBackupArchive({
        dbCtx: this.dbCtx,
        config: this.config,
        filenamePrefix: 'pre-restore-rollback'
      });
      rollbackFilename = rollbackArchive.filename;
      rollbackPath = path.join(this.config.backupsDir, rollbackFilename);
      fs.writeFileSync(rollbackPath, rollbackArchive.buffer);

      // Step 3: Close live SQLite connection, remove WAL/SHM sidecars, replace DB & book files
      this.stopScheduler();
      this.dbCtx.close();

      try {
        for (const suffix of ['-wal', '-shm']) {
          const sidecar = `${this.config.dbPath}${suffix}`;
          if (fs.existsSync(sidecar)) {
            fs.rmSync(sidecar, { force: true });
          }
        }

        const tempReplace = `${this.config.dbPath}.restoring`;
        fs.writeFileSync(tempReplace, extracted.dbBuffer);
        fs.renameSync(tempReplace, this.config.dbPath);

        // Replace books resource directory cleanly
        const stagingBooksDir = `${this.config.booksDir}.restoring`;
        fs.rmSync(stagingBooksDir, { recursive: true, force: true });
        fs.mkdirSync(stagingBooksDir, { recursive: true });

        for (const file of extracted.bookFiles) {
          const dest = path.resolve(stagingBooksDir, ...file.relPath.split('/'));
          if (!dest.startsWith(stagingBooksDir)) continue;
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, file.data);
        }

        fs.rmSync(this.config.booksDir, { recursive: true, force: true });
        fs.renameSync(stagingBooksDir, this.config.booksDir);

        // Step 4: Reopen DB (runs migrations idempotently if older schema was restored)
        this.dbCtx.reopen();
      } catch (swapErr) {
        // Attempt automatic rollback from safety snapshot
        if (rollbackPath && fs.existsSync(rollbackPath)) {
          try {
            const rb = await inspectAndExtractBackupArchive(fs.readFileSync(rollbackPath));
            fs.writeFileSync(this.config.dbPath, rb.dbBuffer);
          } catch {
            // Best effort
          }
        }
        this.dbCtx.reopen();
        throw swapErr;
      }

      this.reloadScheduler();

      const booksCount = Number(
        (this.dbCtx.db.prepare('SELECT COUNT(*) AS cnt FROM books').get() as { cnt: number }).cnt
      );
      const vocabCount = Number(
        (this.dbCtx.db.prepare('SELECT COUNT(*) AS cnt FROM vocab_items').get() as { cnt: number })
          .cnt
      );

      return {
        ok: true,
        restoredBooksCount: booksCount,
        restoredVocabCount: vocabCount,
        schemaVersion: this.dbCtx.schemaVersion,
        rollbackFilename
      };
    } finally {
      this.isRestoring = false;
    }
  }

  async testRemoteConnection(draftInput?: BackupConfigUpdateInput): Promise<RemoteTestResult> {
    const saved = this.getRuntimeConfig();
    const effective: BackupRuntimeConfig = draftInput
      ? {
          provider: draftInput.provider,
          scheduleEnabled: draftInput.scheduleEnabled,
          cronExpression: draftInput.cronExpression,
          retentionCount: draftInput.retentionCount,
          encryptBackups: draftInput.encryptBackups,
          encryptionPassword:
            draftInput.encryptionPassword?.trim() || saved.encryptionPassword,
          webdav: {
            url: draftInput.webdav.url,
            username: draftInput.webdav.username,
            remotePath: draftInput.webdav.remotePath || '/ReadBookBackups'
          },
          webdavPassword: draftInput.webdav.password?.trim() || saved.webdavPassword,
          s3: {
            endpoint: draftInput.s3.endpoint,
            region: draftInput.s3.region || 'auto',
            bucket: draftInput.s3.bucket,
            prefix: draftInput.s3.prefix || 'readbook-backups/',
            accessKeyId: draftInput.s3.accessKeyId,
            forcePathStyle: draftInput.s3.forcePathStyle
          },
          s3SecretAccessKey: draftInput.s3.secretAccessKey?.trim() || saved.s3SecretAccessKey
        }
      : saved;

    if (effective.provider === 'none') {
      return {
        ok: false,
        provider: 'webdav',
        message: '请先选择 WebDAV 或 S3 兼容存储方式'
      };
    }

    try {
      const adapter = this.buildAdapterFromRuntime(effective);
      return await adapter.testConnection();
    } catch (err) {
      return {
        ok: false,
        provider: effective.provider,
        message: err instanceof Error ? err.message : String(err)
      };
    }
  }

  async runRemoteBackup(): Promise<{
    record: BackupRecordItem;
    prunedCount: number;
  }> {
    const rt = this.getRuntimeConfig();
    if (rt.provider === 'none') {
      throw new Error('尚未启用远程备份存储，请先配置 WebDAV 或 S3');
    }

    if (rt.encryptBackups && !rt.encryptionPassword) {
      throw new Error('已开启备份加密，但尚未设置备份加密密码');
    }

    const adapter = this.buildAdapterFromRuntime(rt);
    const archive = await createBackupArchive({
      dbCtx: this.dbCtx,
      config: this.config,
      encryptionPassword: rt.encryptBackups ? rt.encryptionPassword : undefined
    });

    try {
      await adapter.upload(archive.filename, archive.buffer);

      // Prune older remote backups beyond retentionCount
      let prunedCount = 0;
      try {
        const remoteFiles = await adapter.list();
        if (remoteFiles.length > rt.retentionCount) {
          const toDelete = remoteFiles.slice(rt.retentionCount);
          for (const oldFile of toDelete) {
            await adapter.delete(oldFile.filename);
            prunedCount++;
          }
        }
      } catch {
        // Retention pruning failure shouldn't mark a successful upload as failed
      }

      const record = this.recordAudit({
        target: rt.provider,
        filename: archive.filename,
        sizeBytes: archive.buffer.length,
        sha256: archive.sha256,
        encrypted: archive.encrypted,
        status: 'success'
      });

      return { record, prunedCount };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordAudit({
        target: rt.provider,
        filename: archive.filename,
        sizeBytes: archive.buffer.length,
        sha256: archive.sha256,
        encrypted: archive.encrypted,
        status: 'failed',
        errorMessage: message
      });
      throw err;
    }
  }

  async listRemoteBackups(): Promise<RemoteBackupFile[]> {
    const rt = this.getRuntimeConfig();
    if (rt.provider === 'none') {
      return [];
    }
    const adapter = this.buildAdapterFromRuntime(rt);
    return adapter.list();
  }

  async restoreFromRemote(
    filename: string,
    decryptionPassword?: string
  ): Promise<BackupRestoreResult> {
    const rt = this.getRuntimeConfig();
    if (rt.provider === 'none') {
      throw new Error('尚未配置远程备份存储');
    }
    const adapter = this.buildAdapterFromRuntime(rt);
    const buffer = await adapter.download(filename);
    return this.restoreFromBuffer(buffer, decryptionPassword);
  }

  async deleteRemoteBackup(filename: string): Promise<void> {
    const rt = this.getRuntimeConfig();
    if (rt.provider === 'none') {
      throw new Error('尚未配置远程备份存储');
    }
    const adapter = this.buildAdapterFromRuntime(rt);
    await adapter.delete(filename);
  }
}
