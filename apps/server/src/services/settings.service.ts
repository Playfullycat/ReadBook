import {
  DEFAULT_READER_SETTINGS,
  DEFAULT_VOCAB_PROFILE,
  type AiSettingsUpdateInput,
  type AppSettingsPublic,
  type BackupSettingsPublic,
  type ReaderSettings,
  type VocabProfile
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import type { ServerConfig } from '../config.js';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  maskSecret,
  verifyPassword
} from '../lib/crypto.js';

export interface AiRuntimeConfig {
  baseUrl: string;
  apiKey: string;
  fastModel: string;
  strongModel: string;
  timeoutMs: number;
  concurrency: number;
}

interface StoredAiConfig {
  baseUrl: string;
  fastModel: string;
  strongModel: string;
  timeoutMs: number;
  concurrency: number;
}

const DEFAULT_AI_CONFIG: StoredAiConfig = {
  baseUrl: 'https://api.deepseek.com/v1',
  fastModel: 'deepseek-chat',
  strongModel: 'deepseek-chat',
  timeoutMs: 45000,
  concurrency: 3
};

const DEFAULT_BACKUP_PUBLIC: BackupSettingsPublic = {
  provider: 'none',
  scheduleEnabled: false,
  cronExpression: '0 3 * * *',
  retentionCount: 7,
  encryptBackups: false,
  hasEncryptionPassword: false,
  webdav: {
    url: '',
    username: '',
    hasPassword: false,
    remotePath: '/ReadBookBackups'
  },
  s3: {
    endpoint: '',
    region: 'auto',
    bucket: '',
    prefix: 'readbook-backups/',
    accessKeyId: '',
    hasSecretAccessKey: false,
    forcePathStyle: true
  }
};

export class SettingsService {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly config: ServerConfig
  ) {}

  private getRaw(key: string): { value: string; encrypted: number } | undefined {
    const row = this.dbCtx.db
      .prepare('SELECT value, encrypted FROM settings WHERE key = ?')
      .get(key) as { value: string; encrypted: number } | undefined;
    return row;
  }

  private setRaw(key: string, value: string, encrypted = false): void {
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

  private deleteRaw(key: string): void {
    this.dbCtx.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  private getJson<T>(key: string, fallback: T): T {
    const row = this.getRaw(key);
    if (!row) return fallback;
    try {
      const raw = row.encrypted ? decryptSecret(row.value, this.config.appSecret) : row.value;
      return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
    } catch {
      return fallback;
    }
  }

  private getSecret(key: string): string {
    const row = this.getRaw(key);
    if (!row || !row.value) return '';
    try {
      return row.encrypted ? decryptSecret(row.value, this.config.appSecret) : row.value;
    } catch {
      return '';
    }
  }

  getAiRuntimeConfig(): AiRuntimeConfig {
    const base = this.getJson<StoredAiConfig>('ai.config', DEFAULT_AI_CONFIG);
    const apiKey = this.getSecret('ai.apiKey');
    return {
      ...base,
      apiKey
    };
  }

  updateAiSettings(input: AiSettingsUpdateInput): AppSettingsPublic {
    const stored: StoredAiConfig = {
      baseUrl: input.baseUrl.trim(),
      fastModel: input.fastModel.trim(),
      strongModel: input.strongModel.trim(),
      timeoutMs: input.timeoutMs,
      concurrency: input.concurrency
    };
    this.setRaw('ai.config', JSON.stringify(stored), false);

    if (input.clearApiKey) {
      this.deleteRaw('ai.apiKey');
    } else if (typeof input.apiKey === 'string' && input.apiKey.trim().length > 0) {
      this.setRaw('ai.apiKey', input.apiKey.trim(), true);
    }

    return this.getPublicSettings();
  }

  getReaderSettings(): ReaderSettings {
    return this.getJson<ReaderSettings>('reader.config', DEFAULT_READER_SETTINGS);
  }

  updateReaderSettings(input: ReaderSettings): ReaderSettings {
    this.setRaw('reader.config', JSON.stringify(input), false);
    return this.getReaderSettings();
  }

  getVocabProfile(): VocabProfile {
    return this.getJson<VocabProfile>('vocab.profile', DEFAULT_VOCAB_PROFILE);
  }

  updateVocabProfile(input: VocabProfile): VocabProfile {
    this.setRaw('vocab.profile', JSON.stringify(input), false);
    return this.getVocabProfile();
  }

  getAuthState(): {
    enabled: boolean;
    managedByEnv: boolean;
    verifier: string | null;
  } {
    if (this.config.envAuthPassword) {
      return {
        enabled: true,
        managedByEnv: true,
        verifier: `env:${this.config.envAuthPassword}`
      };
    }

    const dbHash = this.getSecret('security.passwordHash');
    if (dbHash) {
      return {
        enabled: true,
        managedByEnv: false,
        verifier: dbHash
      };
    }

    return {
      enabled: false,
      managedByEnv: false,
      verifier: null
    };
  }

  verifyAccessPassword(password: string): boolean {
    if (this.config.envAuthPassword) {
      return password === this.config.envAuthPassword;
    }
    const dbHash = this.getSecret('security.passwordHash');
    if (!dbHash) return true;
    return verifyPassword(password, dbHash);
  }

  updateAccessPassword(currentPassword: string | undefined, newPassword: string | null): void {
    if (this.config.envAuthPassword) {
      throw new Error('访问密码当前由环境变量 AUTH_PASSWORD 接管，请在部署配置中修改');
    }

    const existingHash = this.getSecret('security.passwordHash');
    if (existingHash) {
      if (!currentPassword || !verifyPassword(currentPassword, existingHash)) {
        throw new Error('当前密码不正确');
      }
    }

    if (newPassword === null) {
      this.deleteRaw('security.passwordHash');
    } else {
      const hashed = hashPassword(newPassword);
      this.setRaw('security.passwordHash', hashed, true);
    }
  }

  getPublicSettings(): AppSettingsPublic {
    const ai = this.getAiRuntimeConfig();
    const auth = this.getAuthState();
    const backup = this.getJson<BackupSettingsPublic>('backup.config', DEFAULT_BACKUP_PUBLIC);

    return {
      ai: {
        baseUrl: ai.baseUrl,
        hasApiKey: ai.apiKey.length > 0,
        apiKeyMasked: maskSecret(ai.apiKey),
        fastModel: ai.fastModel,
        strongModel: ai.strongModel,
        timeoutMs: ai.timeoutMs,
        concurrency: ai.concurrency
      },
      reader: this.getReaderSettings(),
      vocabProfile: this.getVocabProfile(),
      backup,
      security: {
        passwordEnabled: auth.enabled,
        managedByEnv: auth.managedByEnv
      }
    };
  }
}
