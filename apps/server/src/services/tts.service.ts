import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  FishVoiceListRequestInput,
  FishVoiceListResponse,
  TtsCacheStats,
  TtsSpeakRequestInput,
  TtsTestRequestInput,
  TtsTestResult
} from '@readbook/shared';
import type { ServerConfig } from '../config.js';
import type { SettingsService, TtsRuntimeConfig } from './settings.service.js';
import {
  FISH_AUDIO_API_BASE,
  listFishVoices,
  synthesizeSpeech,
  type TtsSynthesizeOptions
} from '../lib/tts-client.js';

interface CacheMeta {
  contentType: string;
  createdAt: number;
}

interface MemoryCacheEntry {
  audio: Buffer;
  contentType: string;
  lastUsedAt: number;
}

const MAX_CACHE_FILES = 300;
const MAX_CACHE_BYTES = 80 * 1024 * 1024; // 80 MB

type RemoteTtsConfig = TtsRuntimeConfig & { provider: Exclude<TtsRuntimeConfig['provider'], 'browser'> };

export class TtsService {
  private readonly useDiskCache: boolean;
  private readonly memCache = new Map<string, MemoryCacheEntry>();
  private readonly inflight = new Map<string, Promise<{ audio: Buffer; contentType: string; latencyMs: number }>>();

  constructor(
    private readonly settingsService: SettingsService,
    private readonly config: ServerConfig,
    private readonly fetchImpl?: typeof fetch
  ) {
    this.useDiskCache = this.config.dbPath !== ':memory:';
  }

  private pick<T>(override: T | undefined, base: T): T {
    return override !== undefined ? override : base;
  }

  private resolveEffectiveConfig(
    base: TtsRuntimeConfig,
    overrides: Partial<TtsTestRequestInput> = {}
  ): TtsRuntimeConfig {
    const trimmedKey = (val: string | undefined) =>
      val !== undefined && val.trim().length > 0 ? val.trim() : undefined;

    const merged: TtsRuntimeConfig = {
      ...base,
      provider: this.pick(overrides.provider, base.provider),
      accent: this.pick(overrides.accent, base.accent),
      speed: this.pick(overrides.speed, base.speed),
      fishApiKey: trimmedKey(overrides.fishApiKey) ?? base.fishApiKey,
      fishModel: this.pick(overrides.fishModel?.trim(), base.fishModel),
      fishVoiceId: this.pick(overrides.fishVoiceId?.trim(), base.fishVoiceId),
      fishLatency: this.pick(overrides.fishLatency, base.fishLatency),
      baseUrl: this.pick(overrides.baseUrl?.trim(), base.baseUrl),
      apiKey: trimmedKey(overrides.apiKey) ?? base.apiKey,
      reuseAiCredentials: this.pick(overrides.reuseAiCredentials, base.reuseAiCredentials),
      model: this.pick(overrides.model?.trim(), base.model),
      voice: this.pick(overrides.voice?.trim(), base.voice),
      responseFormat: this.pick(overrides.responseFormat, base.responseFormat),
      instructions: this.pick(overrides.instructions?.trim(), base.instructions),
      customMethod: this.pick(overrides.customMethod, base.customMethod),
      customApiKeyHeader: this.pick(overrides.customApiKeyHeader?.trim(), base.customApiKeyHeader),
      customHeaders: this.pick(overrides.customHeaders?.trim(), base.customHeaders),
      customBodyTemplate: this.pick(overrides.customBodyTemplate?.trim(), base.customBodyTemplate)
    };

    if (merged.provider === 'openai_compatible' && merged.reuseAiCredentials) {
      const ai = this.settingsService.getAiRuntimeConfig();
      if (!merged.baseUrl) merged.baseUrl = ai.baseUrl;
      if (!merged.apiKey) merged.apiKey = ai.apiKey;
    }

    return merged;
  }

  private toSynthOptions(
    cfg: RemoteTtsConfig,
    text: string,
    timeoutMs?: number
  ): TtsSynthesizeOptions {
    if (cfg.provider === 'fish_audio') {
      return {
        provider: 'fish_audio',
        text,
        baseUrl: FISH_AUDIO_API_BASE,
        apiKey: cfg.fishApiKey,
        model: cfg.fishModel || 's2.1-pro',
        voice: cfg.fishVoiceId,
        accent: cfg.accent,
        speed: cfg.speed,
        responseFormat: cfg.responseFormat,
        fishLatency: cfg.fishLatency,
        timeoutMs,
        fetchImpl: this.fetchImpl
      };
    }

    return {
      provider: cfg.provider,
      text,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      voice: cfg.voice,
      accent: cfg.accent,
      speed: cfg.speed,
      responseFormat: cfg.responseFormat,
      instructions: cfg.instructions,
      customMethod: cfg.customMethod,
      customApiKeyHeader: cfg.customApiKeyHeader,
      customHeaders: cfg.customHeaders,
      customBodyTemplate: cfg.customBodyTemplate,
      timeoutMs,
      fetchImpl: this.fetchImpl
    };
  }

  private buildCacheKey(cfg: RemoteTtsConfig, text: string): string {
    const normalizedText = text.replace(/\s+/g, ' ').trim();
    const engineFingerprint =
      cfg.provider === 'fish_audio'
        ? {
            model: cfg.fishModel,
            voice: cfg.fishVoiceId,
            latency: cfg.fishLatency
          }
        : {
            baseUrl: cfg.baseUrl,
            model: cfg.model,
            voice: cfg.voice,
            instructions: cfg.instructions,
            customMethod: cfg.customMethod,
            customBodyTemplate: cfg.customBodyTemplate
          };

    const payload = JSON.stringify({
      provider: cfg.provider,
      ...engineFingerprint,
      accent: cfg.accent,
      speed: Number(cfg.speed.toFixed(2)),
      responseFormat: cfg.responseFormat,
      text: normalizedText
    });
    return crypto.createHash('sha256').update(payload).digest('hex');
  }

  private readCache(key: string): { audio: Buffer; contentType: string } | null {
    const memHit = this.memCache.get(key);
    if (memHit) {
      memHit.lastUsedAt = Date.now();
      return { audio: memHit.audio, contentType: memHit.contentType };
    }

    if (!this.useDiskCache) return null;

    const audioPath = path.join(this.config.ttsCacheDir, `${key}.audio`);
    const metaPath = path.join(this.config.ttsCacheDir, `${key}.meta.json`);
    if (!fs.existsSync(audioPath) || !fs.existsSync(metaPath)) {
      return null;
    }

    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as CacheMeta;
      const audio = fs.readFileSync(audioPath);
      if (audio.byteLength === 0) return null;
      const now = new Date();
      try {
        fs.utimesSync(audioPath, now, now);
      } catch {
        // ignore
      }
      return { audio, contentType: meta.contentType || 'audio/mpeg' };
    } catch {
      return null;
    }
  }

  private writeCache(key: string, audio: Buffer, contentType: string): void {
    if (!this.useDiskCache) {
      this.memCache.set(key, { audio, contentType, lastUsedAt: Date.now() });
      if (this.memCache.size > MAX_CACHE_FILES) {
        const oldest = [...this.memCache.entries()].sort(
          (a, b) => a[1].lastUsedAt - b[1].lastUsedAt
        );
        for (const [oldKey] of oldest.slice(0, this.memCache.size - MAX_CACHE_FILES)) {
          this.memCache.delete(oldKey);
        }
      }
      return;
    }

    try {
      fs.mkdirSync(this.config.ttsCacheDir, { recursive: true });
      const audioPath = path.join(this.config.ttsCacheDir, `${key}.audio`);
      const metaPath = path.join(this.config.ttsCacheDir, `${key}.meta.json`);
      fs.writeFileSync(audioPath, audio);
      const meta: CacheMeta = { contentType, createdAt: Date.now() };
      fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');
      this.pruneDiskCache();
    } catch {
      // Cache write failure should never break live playback
    }
  }

  private pruneDiskCache(): void {
    if (!this.useDiskCache || !fs.existsSync(this.config.ttsCacheDir)) return;
    try {
      const files = fs
        .readdirSync(this.config.ttsCacheDir)
        .filter((f) => f.endsWith('.audio'))
        .map((f) => {
          const full = path.join(this.config.ttsCacheDir, f);
          const stat = fs.statSync(full);
          return { key: f.slice(0, -'.audio'.length), size: stat.size, mtimeMs: stat.mtimeMs };
        })
        .sort((a, b) => a.mtimeMs - b.mtimeMs);

      let totalBytes = files.reduce((sum, f) => sum + f.size, 0);
      let count = files.length;

      for (const item of files) {
        if (count <= MAX_CACHE_FILES && totalBytes <= MAX_CACHE_BYTES) break;
        for (const suffix of ['.audio', '.meta.json']) {
          try {
            fs.unlinkSync(path.join(this.config.ttsCacheDir, `${item.key}${suffix}`));
          } catch {
            // ignore
          }
        }
        count -= 1;
        totalBytes -= item.size;
      }
    } catch {
      // ignore
    }
  }

  async speak(input: TtsSpeakRequestInput): Promise<{
    audio: Buffer;
    contentType: string;
    cached: boolean;
    latencyMs: number;
  }> {
    const stored = this.settingsService.getTtsRuntimeConfig();
    const voiceOverride: Partial<TtsTestRequestInput> =
      input.voice === undefined
        ? {}
        : stored.provider === 'fish_audio'
          ? { fishVoiceId: input.voice }
          : { voice: input.voice };

    const effective = this.resolveEffectiveConfig(stored, {
      ...voiceOverride,
      accent: input.accent,
      speed: input.speed
    });

    if (effective.provider === 'browser') {
      throw new Error('当前 TTS 引擎为「浏览器内置语音」，由浏览器本地朗读，无需请求服务端');
    }
    const remote = effective as RemoteTtsConfig;

    const cacheKey = this.buildCacheKey(remote, input.text);
    const cached = this.readCache(cacheKey);
    if (cached) {
      return { audio: cached.audio, contentType: cached.contentType, cached: true, latencyMs: 0 };
    }

    // Deduplicate concurrent identical requests (e.g. prefetch + click on the same sentence)
    let pending = this.inflight.get(cacheKey);
    if (!pending) {
      pending = synthesizeSpeech(this.toSynthOptions(remote, input.text)).then((res) => {
        this.writeCache(cacheKey, res.audio, res.contentType);
        return res;
      });
      this.inflight.set(cacheKey, pending);
      pending.finally(() => this.inflight.delete(cacheKey)).catch(() => undefined);
    }

    const result = await pending;
    return {
      audio: result.audio,
      contentType: result.contentType,
      cached: false,
      latencyMs: result.latencyMs
    };
  }

  async testConnection(input: TtsTestRequestInput): Promise<TtsTestResult> {
    const stored = this.settingsService.getTtsRuntimeConfig();
    const effective = this.resolveEffectiveConfig(stored, input);
    const startedAt = Date.now();

    if (effective.provider === 'browser') {
      return { ok: true, provider: 'browser', latencyMs: 0 };
    }

    try {
      const result = await synthesizeSpeech(
        this.toSynthOptions(effective as RemoteTtsConfig, input.text, 20000)
      );
      return {
        ok: true,
        provider: effective.provider,
        latencyMs: result.latencyMs,
        contentType: result.contentType,
        byteLength: result.audio.byteLength,
        audioBase64: result.audio.toString('base64')
      };
    } catch (err) {
      return {
        ok: false,
        provider: effective.provider,
        latencyMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  async listFishVoices(input: FishVoiceListRequestInput): Promise<FishVoiceListResponse> {
    const stored = this.settingsService.getTtsRuntimeConfig();
    const apiKey =
      input.apiKey !== undefined && input.apiKey.trim().length > 0
        ? input.apiKey.trim()
        : stored.fishApiKey;

    return listFishVoices({
      apiKey,
      query: input.query,
      self: input.self,
      page: input.page,
      pageSize: input.pageSize,
      language: input.language,
      fetchImpl: this.fetchImpl
    });
  }

  getCacheStats(): TtsCacheStats {
    if (!this.useDiskCache) {
      let totalBytes = 0;
      for (const entry of this.memCache.values()) totalBytes += entry.audio.byteLength;
      return { fileCount: this.memCache.size, totalBytes };
    }

    if (!fs.existsSync(this.config.ttsCacheDir)) {
      return { fileCount: 0, totalBytes: 0 };
    }

    let fileCount = 0;
    let totalBytes = 0;
    for (const file of fs.readdirSync(this.config.ttsCacheDir)) {
      if (!file.endsWith('.audio')) continue;
      try {
        totalBytes += fs.statSync(path.join(this.config.ttsCacheDir, file)).size;
        fileCount += 1;
      } catch {
        // ignore
      }
    }
    return { fileCount, totalBytes };
  }

  clearCache(): { clearedFiles: number } {
    let clearedFiles = 0;
    if (this.memCache.size > 0) {
      clearedFiles += this.memCache.size;
      this.memCache.clear();
    }

    if (this.useDiskCache && fs.existsSync(this.config.ttsCacheDir)) {
      for (const file of fs.readdirSync(this.config.ttsCacheDir)) {
        if (!file.endsWith('.audio') && !file.endsWith('.meta.json')) continue;
        try {
          fs.unlinkSync(path.join(this.config.ttsCacheDir, file));
          if (file.endsWith('.audio')) clearedFiles += 1;
        } catch {
          // ignore
        }
      }
    }

    return { clearedFiles };
  }
}
