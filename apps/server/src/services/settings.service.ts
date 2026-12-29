import {
  DEFAULT_READER_SETTINGS,
  DEFAULT_TTS_SETTINGS,
  DEFAULT_VOCAB_PROFILE,
  type AiReasoningEffort,
  type AiSettingsUpdateInput,
  type AppSettingsPublic,
  type BackupSettingsPublic,
  type ReaderSettings,
  type TtsAccent,
  type TtsCustomMethod,
  type TtsFishLatency,
  type TtsProvider,
  type TtsResponseFormat,
  type TtsSettingsUpdateInput,
  type VocabProfile
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import type { ServerConfig } from '../config.js';
import {
  constantTimeEqualStrings,
  decryptSecret,
  encryptSecret,
  hashPassword,
  maskSecret,
  verifyPassword,
  verifyPasswordAsync
} from '../lib/crypto.js';
import { isSameUrlOrigin } from '../lib/url-guard.js';

export interface AiRuntimeConfig {
  baseUrl: string;
  apiKey: string;
  fastModel: string;
  strongModel: string;
  fastReasoningEffort: AiReasoningEffort;
  strongReasoningEffort: AiReasoningEffort;
  timeoutMs: number;
  concurrency: number;
}

function isKeylessLocalEndpoint(baseUrl: string): boolean {
  return /localhost|127\.0\.0\.1|ollama|host\.docker\.internal/i.test(baseUrl);
}

export function isAiReady(ai: AiRuntimeConfig): boolean {
  if (!ai.baseUrl.trim()) return false;
  if (ai.apiKey.trim().length > 0) return true;
  return isKeylessLocalEndpoint(ai.baseUrl);
}

interface StoredAiConfig {
  baseUrl: string;
  fastModel: string;
  strongModel: string;
  fastReasoningEffort?: AiReasoningEffort;
  strongReasoningEffort?: AiReasoningEffort;
  timeoutMs: number;
  concurrency: number;
}

export interface TtsRuntimeConfig {
  provider: TtsProvider;
  accent: TtsAccent;
  speed: number;
  browserVoiceName: string;
  browserPitch: number;
  fishApiKey: string;
  fishModel: string;
  fishVoiceId: string;
  fishVoiceLabel: string;
  fishLatency: TtsFishLatency;
  baseUrl: string;
  apiKey: string;
  reuseAiCredentials: boolean;
  model: string;
  voice: string;
  responseFormat: TtsResponseFormat;
  instructions: string;
  customMethod: TtsCustomMethod;
  customApiKeyHeader: string;
  customHeaders: string;
  customBodyTemplate: string;
  fallbackToBrowser: boolean;
  autoPrefetchChapter: boolean;
  autoPrefetchAfterAiWrite: boolean;
}

type StoredTtsConfig = Omit<TtsRuntimeConfig, 'apiKey' | 'fishApiKey'>;

const DEFAULT_TTS_CONFIG: StoredTtsConfig = {
  provider: DEFAULT_TTS_SETTINGS.provider,
  accent: DEFAULT_TTS_SETTINGS.accent,
  speed: DEFAULT_TTS_SETTINGS.speed,
  browserVoiceName: DEFAULT_TTS_SETTINGS.browserVoiceName,
  browserPitch: DEFAULT_TTS_SETTINGS.browserPitch,
  fishModel: DEFAULT_TTS_SETTINGS.fishModel,
  fishVoiceId: DEFAULT_TTS_SETTINGS.fishVoiceId,
  fishVoiceLabel: DEFAULT_TTS_SETTINGS.fishVoiceLabel,
  fishLatency: DEFAULT_TTS_SETTINGS.fishLatency,
  baseUrl: DEFAULT_TTS_SETTINGS.baseUrl,
  reuseAiCredentials: DEFAULT_TTS_SETTINGS.reuseAiCredentials,
  model: DEFAULT_TTS_SETTINGS.model,
  voice: DEFAULT_TTS_SETTINGS.voice,
  responseFormat: DEFAULT_TTS_SETTINGS.responseFormat,
  instructions: DEFAULT_TTS_SETTINGS.instructions,
  customMethod: DEFAULT_TTS_SETTINGS.customMethod,
  customApiKeyHeader: DEFAULT_TTS_SETTINGS.customApiKeyHeader,
  customHeaders: DEFAULT_TTS_SETTINGS.customHeaders,
  customBodyTemplate: DEFAULT_TTS_SETTINGS.customBodyTemplate,
  fallbackToBrowser: DEFAULT_TTS_SETTINGS.fallbackToBrowser,
  autoPrefetchChapter: DEFAULT_TTS_SETTINGS.autoPrefetchChapter,
  autoPrefetchAfterAiWrite: DEFAULT_TTS_SETTINGS.autoPrefetchAfterAiWrite
};

const DEFAULT_AI_CONFIG: StoredAiConfig = {
  baseUrl: 'https://api.deepseek.com/v1',
  fastModel: 'deepseek-chat',
  strongModel: 'deepseek-chat',
  fastReasoningEffort: 'auto',
  strongReasoningEffort: 'auto',
  timeoutMs: 90000,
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
  ) {
    this.migrateLegacyEncryptedPasswordHash();
  }

  private migrateLegacyEncryptedPasswordHash(): void {
    const row = this.getRaw('security.passwordHash');
    if (!row || !row.value || !row.encrypted) return;
    try {
      const decrypted = decryptSecret(row.value, this.config.appSecret);
      if (decrypted) {
        this.setRaw('security.passwordHash', decrypted, false);
      }
    } catch {
      // Leave encrypted row untouched so readPasswordHashState fails closed
    }
  }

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
      fastReasoningEffort: base.fastReasoningEffort ?? 'auto',
      strongReasoningEffort: base.strongReasoningEffort ?? 'auto',
      apiKey
    };
  }

  updateAiSettings(input: AiSettingsUpdateInput): AppSettingsPublic {
    const prev = this.getAiRuntimeConfig();
    const nextBaseUrl = input.baseUrl.trim();
    const stored: StoredAiConfig = {
      baseUrl: nextBaseUrl,
      fastModel: input.fastModel.trim(),
      strongModel: input.strongModel.trim(),
      fastReasoningEffort: input.fastReasoningEffort ?? prev.fastReasoningEffort ?? 'auto',
      strongReasoningEffort: input.strongReasoningEffort ?? prev.strongReasoningEffort ?? 'auto',
      timeoutMs: input.timeoutMs,
      concurrency: input.concurrency
    };
    this.setRaw('ai.config', JSON.stringify(stored), false);

    const hasNewApiKey = typeof input.apiKey === 'string' && input.apiKey.trim().length > 0;
    const originChanged =
      prev.baseUrl.trim().length > 0 && (!nextBaseUrl || !isSameUrlOrigin(nextBaseUrl, prev.baseUrl));

    if (input.clearApiKey || (originChanged && !hasNewApiKey)) {
      this.deleteRaw('ai.apiKey');
    } else if (hasNewApiKey) {
      this.setRaw('ai.apiKey', input.apiKey!.trim(), true);
    }

    return this.getPublicSettings();
  }

  getTtsRuntimeConfig(): TtsRuntimeConfig {
    const base = this.getJson<StoredTtsConfig>('tts.config', DEFAULT_TTS_CONFIG);
    const encryptedHeaders = this.getSecret('tts.customHeaders');
    return {
      ...base,
      customHeaders: encryptedHeaders || base.customHeaders || '',
      apiKey: this.getSecret('tts.apiKey'),
      fishApiKey: this.getSecret('tts.fishApiKey')
    };
  }

  updateTtsSettings(input: TtsSettingsUpdateInput): AppSettingsPublic {
    const prev = this.getTtsRuntimeConfig();
    const nextBaseUrl = input.baseUrl.trim();
    const nextCustomHeaders = input.customHeaders.trim();
    const stored: StoredTtsConfig = {
      provider: input.provider,
      accent: input.accent,
      speed: input.speed,
      browserVoiceName: input.browserVoiceName,
      browserPitch: input.browserPitch,
      fishModel: input.fishModel.trim() || 's2.1-pro',
      fishVoiceId: input.fishVoiceId.trim(),
      fishVoiceLabel: input.fishVoiceLabel.trim(),
      fishLatency: input.fishLatency,
      baseUrl: nextBaseUrl,
      reuseAiCredentials: input.reuseAiCredentials,
      model: input.model.trim(),
      voice: input.voice.trim(),
      responseFormat: input.responseFormat,
      instructions: input.instructions.trim(),
      customMethod: input.customMethod,
      customApiKeyHeader: input.customApiKeyHeader.trim(),
      customHeaders: '',
      customBodyTemplate: input.customBodyTemplate.trim(),
      fallbackToBrowser: input.fallbackToBrowser,
      autoPrefetchChapter: input.autoPrefetchChapter,
      autoPrefetchAfterAiWrite: input.autoPrefetchAfterAiWrite
    };
    this.setRaw('tts.config', JSON.stringify(stored), false);

    if (nextCustomHeaders.length > 0) {
      this.setRaw('tts.customHeaders', nextCustomHeaders, true);
    } else {
      this.deleteRaw('tts.customHeaders');
    }

    const hasNewApiKey = typeof input.apiKey === 'string' && input.apiKey.trim().length > 0;
    const originChanged =
      prev.baseUrl.trim().length > 0 && (!nextBaseUrl || !isSameUrlOrigin(nextBaseUrl, prev.baseUrl));

    if (input.clearApiKey || (originChanged && !hasNewApiKey)) {
      this.deleteRaw('tts.apiKey');
    } else if (hasNewApiKey) {
      this.setRaw('tts.apiKey', input.apiKey!.trim(), true);
    }

    if (input.clearFishApiKey) {
      this.deleteRaw('tts.fishApiKey');
    } else if (typeof input.fishApiKey === 'string' && input.fishApiKey.trim().length > 0) {
      this.setRaw('tts.fishApiKey', input.fishApiKey.trim(), true);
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

  private readPasswordHashState(): { hash: string | null; lockedBySecretMismatch: boolean } {
    const row = this.getRaw('security.passwordHash');
    if (!row || !row.value) {
      return { hash: null, lockedBySecretMismatch: false };
    }
    if (!row.encrypted) {
      return { hash: row.value, lockedBySecretMismatch: false };
    }
    try {
      const decrypted = decryptSecret(row.value, this.config.appSecret);
      return { hash: decrypted || null, lockedBySecretMismatch: false };
    } catch {
      return { hash: null, lockedBySecretMismatch: true };
    }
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

    const pwState = this.readPasswordHashState();
    if (pwState.lockedBySecretMismatch) {
      return {
        enabled: true,
        managedByEnv: false,
        verifier: 'locked:app_secret_mismatch'
      };
    }

    if (pwState.hash) {
      return {
        enabled: true,
        managedByEnv: false,
        verifier: pwState.hash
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
      return constantTimeEqualStrings(password, this.config.envAuthPassword);
    }
    const pwState = this.readPasswordHashState();
    if (pwState.lockedBySecretMismatch) return false;
    if (!pwState.hash) return true;
    return verifyPassword(password, pwState.hash);
  }

  async verifyAccessPasswordAsync(password: string): Promise<boolean> {
    if (this.config.envAuthPassword) {
      return constantTimeEqualStrings(password, this.config.envAuthPassword);
    }
    const pwState = this.readPasswordHashState();
    if (pwState.lockedBySecretMismatch) return false;
    if (!pwState.hash) return true;
    return verifyPasswordAsync(password, pwState.hash);
  }

  updateAccessPassword(currentPassword: string | undefined, newPassword: string | null): void {
    if (this.config.envAuthPassword) {
      throw new Error('访问密码当前由环境变量 AUTH_PASSWORD 接管，请在部署配置中修改');
    }

    const pwState = this.readPasswordHashState();
    if (pwState.lockedBySecretMismatch) {
      throw new Error('检测到历史加密密钥 APP_SECRET 不匹配，请先恢复原 APP_SECRET 或通过环境变量 AUTH_PASSWORD 接管');
    }

    if (pwState.hash) {
      if (!currentPassword || !verifyPassword(currentPassword, pwState.hash)) {
        throw new Error('当前密码不正确');
      }
    }

    if (newPassword === null) {
      this.deleteRaw('security.passwordHash');
    } else {
      const hashed = hashPassword(newPassword);
      this.setRaw('security.passwordHash', hashed, false);
    }
  }

  getBackupPublicSettings(): BackupSettingsPublic {
    const raw = this.getJson<Partial<BackupSettingsPublic>>('backup.config', {});
    return {
      provider: raw.provider ?? DEFAULT_BACKUP_PUBLIC.provider,
      scheduleEnabled: raw.scheduleEnabled ?? DEFAULT_BACKUP_PUBLIC.scheduleEnabled,
      cronExpression: raw.cronExpression ?? DEFAULT_BACKUP_PUBLIC.cronExpression,
      retentionCount: raw.retentionCount ?? DEFAULT_BACKUP_PUBLIC.retentionCount,
      encryptBackups: raw.encryptBackups ?? DEFAULT_BACKUP_PUBLIC.encryptBackups,
      hasEncryptionPassword: this.getSecret('backup.encryptionPassword').length > 0,
      webdav: {
        url: raw.webdav?.url ?? DEFAULT_BACKUP_PUBLIC.webdav.url,
        username: raw.webdav?.username ?? DEFAULT_BACKUP_PUBLIC.webdav.username,
        remotePath: raw.webdav?.remotePath ?? DEFAULT_BACKUP_PUBLIC.webdav.remotePath,
        hasPassword: this.getSecret('backup.webdavPassword').length > 0
      },
      s3: {
        endpoint: raw.s3?.endpoint ?? DEFAULT_BACKUP_PUBLIC.s3.endpoint,
        region: raw.s3?.region ?? DEFAULT_BACKUP_PUBLIC.s3.region,
        bucket: raw.s3?.bucket ?? DEFAULT_BACKUP_PUBLIC.s3.bucket,
        prefix: raw.s3?.prefix ?? DEFAULT_BACKUP_PUBLIC.s3.prefix,
        accessKeyId: raw.s3?.accessKeyId ?? DEFAULT_BACKUP_PUBLIC.s3.accessKeyId,
        forcePathStyle: raw.s3?.forcePathStyle ?? DEFAULT_BACKUP_PUBLIC.s3.forcePathStyle,
        hasSecretAccessKey: this.getSecret('backup.s3SecretAccessKey').length > 0
      }
    };
  }

  getPublicSettings(): AppSettingsPublic {
    const ai = this.getAiRuntimeConfig();
    const tts = this.getTtsRuntimeConfig();
    const auth = this.getAuthState();
    const backup = this.getBackupPublicSettings();

    return {
      ai: {
        baseUrl: ai.baseUrl,
        hasApiKey: ai.apiKey.length > 0,
        apiKeyMasked: maskSecret(ai.apiKey),
        fastModel: ai.fastModel,
        strongModel: ai.strongModel,
        fastReasoningEffort: ai.fastReasoningEffort,
        strongReasoningEffort: ai.strongReasoningEffort,
        timeoutMs: ai.timeoutMs,
        concurrency: ai.concurrency
      },
      tts: {
        provider: tts.provider,
        accent: tts.accent,
        speed: tts.speed,
        browserVoiceName: tts.browserVoiceName,
        browserPitch: tts.browserPitch,
        hasFishApiKey: tts.fishApiKey.length > 0,
        fishApiKeyMasked: maskSecret(tts.fishApiKey),
        fishModel: tts.fishModel,
        fishVoiceId: tts.fishVoiceId,
        fishVoiceLabel: tts.fishVoiceLabel,
        fishLatency: tts.fishLatency,
        baseUrl: tts.baseUrl,
        hasApiKey: tts.apiKey.length > 0,
        apiKeyMasked: maskSecret(tts.apiKey),
        reuseAiCredentials: tts.reuseAiCredentials,
        model: tts.model,
        voice: tts.voice,
        responseFormat: tts.responseFormat,
        instructions: tts.instructions,
        customMethod: tts.customMethod,
        customApiKeyHeader: tts.customApiKeyHeader,
        customHeaders: tts.customHeaders,
        customBodyTemplate: tts.customBodyTemplate,
        fallbackToBrowser: tts.fallbackToBrowser,
        autoPrefetchChapter: tts.autoPrefetchChapter,
        autoPrefetchAfterAiWrite: tts.autoPrefetchAfterAiWrite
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
