import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ChapterTtsStatusResponse,
  FishVoiceListRequestInput,
  FishVoiceListResponse,
  TtsCacheStats,
  TtsPrefetchJobSummary,
  TtsSpeakRequestInput,
  TtsTestRequestInput,
  TtsTestResult
} from '@readbook/shared';
import type { ServerConfig } from '../config.js';
import type { DatabaseContext } from '../db/index.js';
import type { SettingsService, TtsRuntimeConfig } from './settings.service.js';
import {
  FISH_AUDIO_API_BASE,
  listFishVoices,
  synthesizeSpeech,
  type TtsSynthesizeOptions
} from '../lib/tts-client.js';
import { isSameUrlOrigin } from '../lib/url-guard.js';

interface CacheMeta {
  contentType: string;
  createdAt: number;
}

interface MemoryCacheEntry {
  audio: Buffer;
  contentType: string;
  lastUsedAt: number;
}

const MAX_CACHE_FILES = 3000;
const MAX_CACHE_BYTES = 500 * 1024 * 1024;
const MAX_STORED_PREFETCH_JOBS = 100;
const PRUNE_WRITE_INTERVAL = 20;
const PRUNE_TIME_INTERVAL_MS = 10_000;
const FATAL_PREFETCH_ERROR_RE = /HTTP 401|HTTP 402|HTTP 403|API Key|余额不足|quota/i;

type RemoteTtsConfig = TtsRuntimeConfig & { provider: Exclude<TtsRuntimeConfig['provider'], 'browser'> };

export class TtsService {
  private readonly useDiskCache: boolean;
  private readonly memCache = new Map<string, MemoryCacheEntry>();
  private readonly inflight = new Map<string, Promise<{ audio: Buffer; contentType: string; latencyMs: number }>>();
  private readonly prefetchJobs = new Map<string, TtsPrefetchJobSummary>();
  private readonly activeChapterJobs = new Map<string, string>();
  private readonly cancelledJobs = new Set<string>();
  private readonly jobPromises = new Map<string, Promise<void>>();
  private cacheEpoch = 0;
  private writesSinceLastPrune = 0;
  private lastPruneAt = 0;

  constructor(
    private readonly settingsService: SettingsService,
    private readonly config: ServerConfig,
    private readonly fetchImpl?: typeof fetch,
    private readonly dbCtx?: DatabaseContext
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

    const explicitKey = trimmedKey(overrides.apiKey);
    const explicitBaseUrl = overrides.baseUrl?.trim();

    if (
      (merged.provider === 'openai_compatible' || merged.provider === 'custom_http') &&
      explicitBaseUrl &&
      base.baseUrl.trim().length > 0 &&
      !isSameUrlOrigin(explicitBaseUrl, base.baseUrl) &&
      overrides.customHeaders === undefined &&
      base.customHeaders.trim().length > 0
    ) {
      throw new Error('更换 TTS 接口地址测试时，请重新提供或清空自定义请求头');
    }

    if (merged.provider === 'openai_compatible' && merged.reuseAiCredentials) {
      const ai = this.settingsService.getAiRuntimeConfig();
      const customDifferentOrigin =
        explicitBaseUrl &&
        explicitBaseUrl !== base.baseUrl &&
        !isSameUrlOrigin(explicitBaseUrl, ai.baseUrl);
      if (customDifferentOrigin) {
        if (!explicitKey && ai.apiKey.length > 0) {
          throw new Error('更换 TTS 接口地址测试时，请显式填写 API Key 或取消复用 AI 密钥');
        }
        merged.baseUrl = explicitBaseUrl;
        merged.apiKey = explicitKey ?? '';
      } else {
        merged.baseUrl = ai.baseUrl;
        merged.apiKey = explicitKey ?? ai.apiKey;
      }
    } else if (
      (merged.provider === 'openai_compatible' || merged.provider === 'custom_http') &&
      explicitBaseUrl &&
      !explicitKey &&
      base.apiKey.length > 0 &&
      !isSameUrlOrigin(explicitBaseUrl, base.baseUrl)
    ) {
      throw new Error('更换 TTS 接口地址测试时，请重新输入对应的 API Key（或先保存配置）');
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
        speed: 1.0,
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
      speed: 1.0,
      responseFormat: cfg.responseFormat,
      instructions: cfg.instructions,
      customMethod: cfg.customMethod,
      customApiKeyHeader: cfg.customApiKeyHeader,
      customHeaders: cfg.customHeaders,
      customBodyTemplate: cfg.customBodyTemplate,
      timeoutMs,
      allowPrivateNetwork: this.config.allowPrivateNetworkUrls,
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
            customHeaders: cfg.customHeaders,
            customBodyTemplate: cfg.customBodyTemplate
          };

    const payload = JSON.stringify({
      provider: cfg.provider,
      ...engineFingerprint,
      accent: cfg.accent,
      responseFormat: cfg.responseFormat,
      text: normalizedText
    });
    return crypto.createHash('sha256').update(payload).digest('hex');
  }

  private hasCache(key: string): boolean {
    if (this.memCache.has(key)) return true;
    if (!this.useDiskCache) return false;
    const audioPath = path.join(this.config.ttsCacheDir, `${key}.audio`);
    const metaPath = path.join(this.config.ttsCacheDir, `${key}.meta.json`);
    return fs.existsSync(audioPath) && fs.existsSync(metaPath);
  }

  private validateRemoteReady(
    cfg: TtsRuntimeConfig
  ): { ok: true; remote: RemoteTtsConfig } | { ok: false; reason: string } {
    if (cfg.provider === 'browser') {
      return { ok: false, reason: '当前为浏览器内置语音，由浏览器本地朗读，无需预合成' };
    }
    if (cfg.provider === 'fish_audio' && !cfg.fishApiKey.trim()) {
      return { ok: false, reason: '尚未配置 Fish Audio API Key' };
    }
    if (cfg.provider === 'openai_compatible' && !cfg.baseUrl.trim()) {
      return { ok: false, reason: '尚未配置 TTS 接口地址' };
    }
    if (cfg.provider === 'custom_http' && !cfg.baseUrl.trim()) {
      return { ok: false, reason: '尚未配置自定义 TTS 接口地址' };
    }
    return { ok: true, remote: cfg as RemoteTtsConfig };
  }

  private loadChapterUniqueSentences(bookId: string, chapterIndex: number): string[] | null {
    if (!this.dbCtx) {
      throw new Error('数据库未初始化，无法读取章节句子');
    }
    const chapter = this.dbCtx.db
      .prepare('SELECT id FROM chapters WHERE book_id = ? AND chapter_index = ?')
      .get(bookId, chapterIndex) as { id: string } | undefined;
    if (!chapter) return null;

    const rows = this.dbCtx.db
      .prepare(
        `SELECT text
         FROM sentences
         WHERE chapter_id = ?
         ORDER BY paragraph_index ASC, sentence_index ASC`
      )
      .all(chapter.id) as Array<{ text: string }>;

    const seen = new Set<string>();
    const texts: string[] = [];
    for (const row of rows) {
      const normalized = row.text.replace(/\s+/g, ' ').trim();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      texts.push(normalized);
    }
    return texts;
  }

  private pruneOldPrefetchJobs(): void {
    if (this.prefetchJobs.size <= MAX_STORED_PREFETCH_JOBS) return;
    for (const [id, job] of this.prefetchJobs.entries()) {
      if (this.prefetchJobs.size <= MAX_STORED_PREFETCH_JOBS) break;
      if (job.status !== 'running') {
        this.prefetchJobs.delete(id);
        const ck = `${job.bookId}:${job.chapterIndex}`;
        if (this.activeChapterJobs.get(ck) === id) {
          this.activeChapterJobs.delete(ck);
        }
      }
    }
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
      } catch {}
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

    const suffix = `${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const audioPath = path.join(this.config.ttsCacheDir, `${key}.audio`);
    const metaPath = path.join(this.config.ttsCacheDir, `${key}.meta.json`);
    const tmpAudio = `${audioPath}.${suffix}`;
    const tmpMeta = `${metaPath}.${suffix}`;
    try {
      fs.mkdirSync(this.config.ttsCacheDir, { recursive: true });
      const meta: CacheMeta = { contentType, createdAt: Date.now() };
      fs.writeFileSync(tmpAudio, audio);
      fs.writeFileSync(tmpMeta, JSON.stringify(meta), 'utf8');
      fs.renameSync(tmpAudio, audioPath);
      fs.renameSync(tmpMeta, metaPath);
      this.writesSinceLastPrune += 1;
      const now = Date.now();
      if (
        this.writesSinceLastPrune >= PRUNE_WRITE_INTERVAL ||
        now - this.lastPruneAt >= PRUNE_TIME_INTERVAL_MS
      ) {
        this.writesSinceLastPrune = 0;
        this.lastPruneAt = now;
        this.pruneDiskCache();
      }
    } catch {
      try {
        if (fs.existsSync(tmpAudio)) fs.unlinkSync(tmpAudio);
      } catch {}
      try {
        if (fs.existsSync(tmpMeta)) fs.unlinkSync(tmpMeta);
      } catch {}
    }
  }

  private pruneDiskCache(): void {
    if (!this.useDiskCache || !fs.existsSync(this.config.ttsCacheDir)) return;
    try {
      const files: Array<{ key: string; size: number; mtimeMs: number }> = [];
      for (const f of fs.readdirSync(this.config.ttsCacheDir)) {
        if (!f.endsWith('.audio')) continue;
        try {
          const full = path.join(this.config.ttsCacheDir, f);
          const stat = fs.statSync(full);
          files.push({ key: f.slice(0, -'.audio'.length), size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {}
      }
      files.sort((a, b) => a.mtimeMs - b.mtimeMs);

      let totalBytes = files.reduce((sum, f) => sum + f.size, 0);
      let count = files.length;

      for (const item of files) {
        if (count <= MAX_CACHE_FILES && totalBytes <= MAX_CACHE_BYTES) break;
        for (const suffix of ['.audio', '.meta.json']) {
          try {
            fs.unlinkSync(path.join(this.config.ttsCacheDir, `${item.key}${suffix}`));
          } catch {}
        }
        count -= 1;
        totalBytes -= item.size;
      }
    } catch {}
  }

  private async synthesizeWithRemote(
    remote: RemoteTtsConfig,
    text: string
  ): Promise<{
    audio: Buffer;
    contentType: string;
    cached: boolean;
    latencyMs: number;
  }> {
    const cacheKey = this.buildCacheKey(remote, text);
    const cached = this.readCache(cacheKey);
    if (cached) {
      return { audio: cached.audio, contentType: cached.contentType, cached: true, latencyMs: 0 };
    }

    let pending = this.inflight.get(cacheKey);
    if (!pending) {
      const startedEpoch = this.cacheEpoch;
      pending = synthesizeSpeech(this.toSynthOptions(remote, text)).then((res) => {
        if (this.cacheEpoch === startedEpoch) {
          this.writeCache(cacheKey, res.audio, res.contentType);
        }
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
      accent: input.accent
    });

    if (effective.provider === 'browser') {
      throw new Error('当前 TTS 引擎为「浏览器内置语音」，由浏览器本地朗读，无需请求服务端');
    }

    return this.synthesizeWithRemote(effective as RemoteTtsConfig, input.text);
  }

  async testConnection(input: TtsTestRequestInput): Promise<TtsTestResult> {
    const stored = this.settingsService.getTtsRuntimeConfig();
    const startedAt = Date.now();
    let effective: TtsRuntimeConfig;
    try {
      effective = this.resolveEffectiveConfig(stored, input);
    } catch (err) {
      return {
        ok: false,
        provider: input.provider ?? stored.provider,
        latencyMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : String(err)
      };
    }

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
      } catch {}
    }
    return { fileCount, totalBytes };
  }

  clearCache(): { clearedFiles: number } {
    this.cacheEpoch += 1;
    let clearedFiles = 0;
    if (this.memCache.size > 0) {
      clearedFiles += this.memCache.size;
      this.memCache.clear();
    }

    if (this.useDiskCache && fs.existsSync(this.config.ttsCacheDir)) {
      for (const file of fs.readdirSync(this.config.ttsCacheDir)) {
        if (!file.endsWith('.audio') && !file.endsWith('.meta.json') && !file.endsWith('.tmp')) {
          continue;
        }
        try {
          fs.unlinkSync(path.join(this.config.ttsCacheDir, file));
          if (file.endsWith('.audio')) clearedFiles += 1;
        } catch {}
      }
    }

    return { clearedFiles };
  }

  getChapterTtsStatus(bookId: string, chapterIndex: number): ChapterTtsStatusResponse {
    const texts = this.loadChapterUniqueSentences(bookId, chapterIndex);
    if (texts === null) {
      throw new Error('章节不存在');
    }

    const chapterKey = `${bookId}:${chapterIndex}`;
    const activeJobId = this.activeChapterJobs.get(chapterKey);
    const candidateJob = activeJobId ? this.prefetchJobs.get(activeJobId) ?? null : null;
    const activeJob =
      candidateJob && (candidateJob.status === 'running' || candidateJob.status === 'failed')
        ? { ...candidateJob }
        : null;

    const stored = this.settingsService.getTtsRuntimeConfig();
    const effective = this.resolveEffectiveConfig(stored);
    const ready = this.validateRemoteReady(effective);

    if (!ready.ok) {
      return {
        bookId,
        chapterIndex,
        supported: false,
        reason: ready.reason,
        totalSentences: texts.length,
        cachedSentences: 0,
        missingSentences: texts.length,
        activeJob
      };
    }

    let cachedSentences = 0;
    for (const text of texts) {
      if (this.hasCache(this.buildCacheKey(ready.remote, text))) {
        cachedSentences += 1;
      }
    }

    return {
      bookId,
      chapterIndex,
      supported: true,
      totalSentences: texts.length,
      cachedSentences,
      missingSentences: texts.length - cachedSentences,
      activeJob
    };
  }

  startChapterPrefetch(bookId: string, chapterIndex: number): TtsPrefetchJobSummary {
    const texts = this.loadChapterUniqueSentences(bookId, chapterIndex);
    if (texts === null) {
      throw new Error('章节不存在');
    }

    const stored = this.settingsService.getTtsRuntimeConfig();
    const effective = this.resolveEffectiveConfig(stored);
    const ready = this.validateRemoteReady(effective);
    if (!ready.ok) {
      throw new Error(ready.reason);
    }

    const chapterKey = `${bookId}:${chapterIndex}`;
    const existingJobId = this.activeChapterJobs.get(chapterKey);
    if (existingJobId) {
      const existing = this.prefetchJobs.get(existingJobId);
      if (existing && existing.status === 'running') {
        return { ...existing };
      }
    }

    const missingTexts: string[] = [];
    let cachedAtStart = 0;
    for (const text of texts) {
      if (this.hasCache(this.buildCacheKey(ready.remote, text))) {
        cachedAtStart += 1;
      } else {
        missingTexts.push(text);
      }
    }

    const nowIso = new Date().toISOString();
    if (missingTexts.length === 0) {
      const doneJob: TtsPrefetchJobSummary = {
        id: crypto.randomUUID(),
        bookId,
        chapterIndex,
        status: 'done',
        totalSentences: texts.length,
        cachedAtStart: texts.length,
        completedSentences: texts.length,
        failedSentences: 0,
        errorMessage: null,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      this.prefetchJobs.set(doneJob.id, doneJob);
      this.pruneOldPrefetchJobs();
      return { ...doneJob };
    }

    const job: TtsPrefetchJobSummary = {
      id: crypto.randomUUID(),
      bookId,
      chapterIndex,
      status: 'running',
      totalSentences: texts.length,
      cachedAtStart,
      completedSentences: cachedAtStart,
      failedSentences: 0,
      errorMessage: null,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    this.prefetchJobs.set(job.id, job);
    this.activeChapterJobs.set(chapterKey, job.id);
    this.pruneOldPrefetchJobs();

    let cursor = 0;
    let fatalError: string | null = null;
    let lastError: string | null = null;

    const worker = async () => {
      while (true) {
        if (this.cancelledJobs.has(job.id) || fatalError !== null) {
          return;
        }
        const idx = cursor;
        if (idx >= missingTexts.length) return;
        cursor += 1;

        try {
          await this.synthesizeWithRemote(ready.remote, missingTexts[idx]);
          if (this.cancelledJobs.has(job.id) || fatalError !== null) {
            return;
          }
          job.completedSentences += 1;
          job.updatedAt = new Date().toISOString();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          lastError = msg;
          if (this.cancelledJobs.has(job.id)) {
            return;
          }
          job.failedSentences += 1;
          job.updatedAt = new Date().toISOString();
          if (FATAL_PREFETCH_ERROR_RE.test(msg)) {
            fatalError = msg;
            job.errorMessage = msg;
            return;
          }
        }
      }
    };

    const workerCount = Math.min(2, missingTexts.length);
    const jobPromise = Promise.all(Array.from({ length: workerCount }, () => worker()))
      .then(() => {
        if (this.cancelledJobs.has(job.id)) {
          job.status = 'cancelled';
        } else if (fatalError !== null) {
          job.status = 'failed';
          job.errorMessage = fatalError;
        } else if (
          job.failedSentences >= missingTexts.length &&
          job.completedSentences === cachedAtStart
        ) {
          job.status = 'failed';
          job.errorMessage = lastError || '章节语音预合成全部失败';
        } else {
          job.status = 'done';
          if (job.failedSentences > 0 && lastError) {
            job.errorMessage = `部分句子预合成失败（${job.failedSentences} 句）：${lastError}`;
          }
        }
        job.updatedAt = new Date().toISOString();
      })
      .finally(() => {
        if (
          this.activeChapterJobs.get(chapterKey) === job.id &&
          job.status !== 'failed'
        ) {
          this.activeChapterJobs.delete(chapterKey);
        }
        this.cancelledJobs.delete(job.id);
        this.jobPromises.delete(job.id);
      });

    this.jobPromises.set(job.id, jobPromise);
    return { ...job };
  }

  getPrefetchJob(jobId: string): TtsPrefetchJobSummary | null {
    const job = this.prefetchJobs.get(jobId);
    return job ? { ...job } : null;
  }

  cancelPrefetchJob(jobId: string): TtsPrefetchJobSummary | null {
    const job = this.prefetchJobs.get(jobId);
    if (!job) return null;

    if (job.status === 'running') {
      this.cancelledJobs.add(jobId);
      job.status = 'cancelled';
      job.updatedAt = new Date().toISOString();
      const chapterKey = `${job.bookId}:${job.chapterIndex}`;
      if (this.activeChapterJobs.get(chapterKey) === jobId) {
        this.activeChapterJobs.delete(chapterKey);
      }
    }

    return { ...job };
  }

  cancelJobsForBook(bookId: string): number {
    let cancelled = 0;
    for (const [jobId, job] of this.prefetchJobs.entries()) {
      if (job.bookId === bookId && job.status === 'running') {
        this.cancelPrefetchJob(jobId);
        cancelled += 1;
      }
    }
    return cancelled;
  }

  cancelAllPrefetchJobs(): void {
    for (const [jobId, job] of this.prefetchJobs.entries()) {
      if (job.status === 'running') {
        this.cancelPrefetchJob(jobId);
      }
    }
  }

  async waitForPrefetchIdle(): Promise<void> {
    while (this.jobPromises.size > 0) {
      await Promise.allSettled(Array.from(this.jobPromises.values()));
    }
  }

  triggerAutoPrefetchIfEnabled(
    bookId: string,
    chapterIndex: number,
    options?: { reason?: 'reader' | 'ai_write'; override?: boolean }
  ): boolean {
    try {
      const stored = this.settingsService.getTtsRuntimeConfig();
      const shouldRun =
        options?.override !== undefined
          ? options.override
          : options?.reason === 'ai_write'
            ? stored.autoPrefetchAfterAiWrite || stored.autoPrefetchChapter
            : stored.autoPrefetchChapter;
      if (!shouldRun) return false;
      const effective = this.resolveEffectiveConfig(stored);
      const ready = this.validateRemoteReady(effective);
      if (!ready.ok) return false;
      this.startChapterPrefetch(bookId, chapterIndex);
      return true;
    } catch {
      return false;
    }
  }
}
