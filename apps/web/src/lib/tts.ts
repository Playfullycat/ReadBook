import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  DEFAULT_TTS_SETTINGS,
  TTS_VOICE_CATALOG,
  type TtsAccent,
  type TtsSettingsPublic,
  type TtsSettingsUpdateInput
} from '@readbook/shared';
import { api } from './api';

/* -------------------------------------------------------------------------- */
/*                                   Types                                    */
/* -------------------------------------------------------------------------- */

export interface TtsQueueItem {
  id: string;
  text: string;
}

export interface TtsPlaybackState {
  status: 'idle' | 'loading' | 'playing' | 'paused';
  activeId: string | null;
  activeText: string | null;
  providerUsed: 'browser' | 'remote' | null;
  notice: string | null;
  error: string | null;
  queue: { label: string; index: number; total: number } | null;
}

export interface SpeakOptions {
  /** Key used to highlight the active button and enable toggle-to-stop */
  id?: string;
  /** Stop instead of restart when the same id is already playing */
  toggle?: boolean;
  speedOverride?: number;
  accentOverride?: TtsAccent;
  voiceOverride?: string;
  /** Explicit settings snapshot (e.g. unsaved draft) */
  settingsOverride?: TtsSettingsPublic;
}

type PlayResult = 'ended' | 'cancelled' | 'error' | 'blocked';

interface ItemOptions {
  speed?: number;
  accent?: TtsAccent;
  voice?: string;
}

const INITIAL_STATE: TtsPlaybackState = {
  status: 'idle',
  activeId: null,
  activeText: null,
  providerUsed: null,
  notice: null,
  error: null,
  queue: null
};

const MAX_CLIENT_AUDIO_CACHE = 60;
const BLOCKED_MSG = '浏览器拦截了自动播放，请再点击一次播放';

/* -------------------------------------------------------------------------- */
/*                                  Helpers                                   */
/* -------------------------------------------------------------------------- */

export function ttsSettingsToUpdatePayload(s: TtsSettingsPublic): TtsSettingsUpdateInput {
  return {
    provider: s.provider,
    accent: s.accent,
    speed: s.speed,
    browserVoiceName: s.browserVoiceName,
    browserPitch: s.browserPitch,
    fishModel: s.fishModel,
    fishVoiceId: s.fishVoiceId,
    fishVoiceLabel: s.fishVoiceLabel,
    fishLatency: s.fishLatency,
    baseUrl: s.baseUrl,
    reuseAiCredentials: s.reuseAiCredentials,
    model: s.model,
    voice: s.voice,
    responseFormat: s.responseFormat,
    instructions: s.instructions,
    customMethod: s.customMethod,
    customApiKeyHeader: s.customApiKeyHeader,
    customHeaders: s.customHeaders,
    customBodyTemplate: s.customBodyTemplate,
    fallbackToBrowser: s.fallbackToBrowser,
    autoPrefetchChapter: s.autoPrefetchChapter,
    autoPrefetchAfterAiWrite: Boolean(s.autoPrefetchAfterAiWrite)
  };
}

/** Human readable description of the currently selected voice */
export function describeTtsVoice(s: TtsSettingsPublic): string {
  switch (s.provider) {
    case 'browser':
      return s.browserVoiceName
        ? s.browserVoiceName.replace(/^Microsoft\s+/i, '').replace(/\s+Online.*$/i, '')
        : `自动 · ${s.accent}`;
    case 'fish_audio':
      return s.fishVoiceLabel || (s.fishVoiceId ? `音色 ${s.fishVoiceId.slice(0, 8)}` : '默认音色');
    default: {
      const hit = TTS_VOICE_CATALOG.find((v) => v.id === s.voice);
      return hit ? hit.label : s.voice || '默认';
    }
  }
}

export function describeTtsProvider(s: TtsSettingsPublic): string {
  switch (s.provider) {
    case 'browser':
      return '浏览器';
    case 'fish_audio':
      return 'Fish Audio';
    case 'openai_compatible':
      return 'OpenAI 兼容';
    default:
      return '自定义';
  }
}

function scoreBrowserVoice(voice: SpeechSynthesisVoice, accent: TtsAccent): number {
  const lang = voice.lang.replace('_', '-').toLowerCase();
  const target = accent.toLowerCase();
  let score = 0;

  if (lang === target) score += 100;
  else if (lang.startsWith('en')) score += 30;
  else return -1;

  const name = voice.name.toLowerCase();
  if (name.includes('natural') || name.includes('neural')) score += 45;
  if (name.includes('online')) score += 30;
  if (name.includes('google')) score += 25;
  if (/samantha|daniel|aria|jenny|sonia|ava|emma|libby|natasha/.test(name)) score += 15;
  if (!voice.localService) score += 10;
  return score;
}

export function isNaturalBrowserVoice(voice: SpeechSynthesisVoice): boolean {
  const name = voice.name.toLowerCase();
  return name.includes('natural') || name.includes('neural') || name.includes('online') || name.includes('google');
}

export function getEnglishBrowserVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  return window.speechSynthesis
    .getVoices()
    .filter((v) => v.lang.toLowerCase().startsWith('en'))
    .sort((a, b) => {
      const diff = scoreBrowserVoice(b, 'en-US') - scoreBrowserVoice(a, 'en-US');
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
}

export function selectBestBrowserVoice(
  voices: SpeechSynthesisVoice[],
  accent: TtsAccent,
  preferredVoiceName?: string
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  if (preferredVoiceName && preferredVoiceName.trim()) {
    const exact = voices.find((v) => v.name === preferredVoiceName);
    if (exact) return exact;
  }
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const v of voices) {
    const sc = scoreBrowserVoice(v, accent);
    if (sc > bestScore) {
      bestScore = sc;
      best = v;
    }
  }
  return best ?? voices[0] ?? null;
}

/** Chrome loads voices asynchronously; wait briefly for them before speaking */
function waitForVoices(timeoutMs = 1500): Promise<SpeechSynthesisVoice[]> {
  const existing = getEnglishBrowserVoices();
  if (existing.length > 0 || typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve) => {
    const synth = window.speechSynthesis;
    const done = () => {
      synth.removeEventListener?.('voiceschanged', done);
      window.clearTimeout(timer);
      resolve(getEnglishBrowserVoices());
    };
    const timer = window.setTimeout(done, timeoutMs);
    synth.addEventListener?.('voiceschanged', done);
  });
}

/** Splits long text into <= maxLen pieces to avoid Chrome cutting utterances after ~15s */
function splitForBrowser(text: string, maxLen = 180): string[] {
  if (text.length <= maxLen) return [text];
  const sentences = text.match(/[^.!?;]+[.!?;]*["')\]]*\s*/g) ?? [text];
  const pieces: string[] = [];
  let buf = '';
  const flush = () => {
    if (buf.trim()) pieces.push(buf.trim());
    buf = '';
  };
  for (const sent of sentences) {
    if ((buf + sent).length <= maxLen) {
      buf += sent;
      continue;
    }
    flush();
    if (sent.length <= maxLen) {
      buf = sent;
      continue;
    }
    // Very long sentence: split on commas, then hard-wrap on spaces
    let part = '';
    for (const clause of sent.split(/(?<=[,:—])\s+/)) {
      if ((part + ' ' + clause).trim().length <= maxLen) {
        part = `${part} ${clause}`.trim();
      } else {
        if (part) pieces.push(part);
        if (clause.length <= maxLen) {
          part = clause;
        } else {
          const words = clause.split(/\s+/);
          part = '';
          for (const w of words) {
            if ((part + ' ' + w).trim().length > maxLen) {
              pieces.push(part);
              part = w;
            } else {
              part = `${part} ${w}`.trim();
            }
          }
        }
      }
    }
    if (part) pieces.push(part);
  }
  flush();
  return pieces.length > 0 ? pieces : [text];
}

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

function clampSpeed(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1.0;
  return Math.min(2.0, Math.max(0.5, v));
}

function applyAudioRate(audio: HTMLAudioElement, rate: number): void {
  const clamped = clampSpeed(rate);
  audio.defaultPlaybackRate = clamped;
  audio.playbackRate = clamped;
  const pitched = audio as HTMLAudioElement & {
    preservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  if ('preservesPitch' in pitched) {
    pitched.preservesPitch = true;
  }
  if ('webkitPreservesPitch' in pitched) {
    pitched.webkitPreservesPitch = true;
  }
}

/* -------------------------------------------------------------------------- */
/*                                 Controller                                 */
/* -------------------------------------------------------------------------- */

class TtsController {
  private state: TtsPlaybackState = INITIAL_STATE;
  private listeners = new Set<() => void>();
  private seq = 0;
  private currentAudio: HTMLAudioElement | null = null;
  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private settleCurrent: ((r: PlayResult) => void) | null = null;
  private noticeTimer: number | null = null;
  private blobCache = new Map<string, string>();
  private cacheEpoch = 0;
  private inflight = new Map<string, { promise: Promise<string>; controller: AbortController }>();

  private queueItems: TtsQueueItem[] = [];
  private queueIndex = 0;
  private queueLabel = '';
  private queueSettings: TtsSettingsPublic | null = null;
  private queueForceBrowser = false;
  private singlePaused = false;
  private playbackRate = 1.0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): TtsPlaybackState => this.state;

  private clearNoticeTimer(): void {
    if (this.noticeTimer) {
      window.clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
  }

  private setState(patch: Partial<TtsPlaybackState>): void {
    if ('notice' in patch || 'error' in patch) {
      this.clearNoticeTimer();
    }
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  private flashMessage(patch: { notice?: string | null; error?: string | null }, ms = 5000): void {
    this.setState(patch);
    this.noticeTimer = window.setTimeout(() => {
      this.noticeTimer = null;
      this.setState({ notice: null, error: null });
    }, ms);
  }

  dismissMessage(): void {
    this.setState({ notice: null, error: null });
  }

  /** Cancels whatever is currently sounding without touching queue position */
  private cancelCurrent(): void {
    this.seq += 1;
    const settle = this.settleCurrent;
    this.settleCurrent = null;
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.removeAttribute('src');
        this.currentAudio.load();
      } catch {
        // ignore
      }
      this.currentAudio = null;
    }
    this.singlePaused = false;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    this.currentUtterance = null;
    settle?.('cancelled');
  }

  private abortAllInflight(): void {
    for (const entry of this.inflight.values()) {
      entry.controller.abort();
    }
    this.inflight.clear();
  }

  stop(): void {
    this.cancelCurrent();
    this.abortAllInflight();
    this.queueItems = [];
    this.queueSettings = null;
    this.queueForceBrowser = false;
    this.setState({
      status: 'idle',
      activeId: null,
      activeText: null,
      providerUsed: null,
      queue: null
    });
  }

  clearClientCache(): void {
    this.cacheEpoch += 1;
    this.abortAllInflight();
    for (const url of this.blobCache.values()) URL.revokeObjectURL(url);
    this.blobCache.clear();
  }

  /* ----------------------------- Remote audio ----------------------------- */

  private remoteVoice(s: TtsSettingsPublic, override?: string): string {
    if (override !== undefined) return override;
    return s.provider === 'fish_audio' ? s.fishVoiceId : s.voice;
  }

  private remoteKey(text: string, s: TtsSettingsPublic, o: ItemOptions): string {
    return JSON.stringify([
      s.provider,
      s.provider === 'fish_audio' ? s.fishModel : s.model,
      s.provider === 'fish_audio' ? s.fishLatency : s.baseUrl,
      this.remoteVoice(s, o.voice),
      o.accent ?? s.accent,
      s.responseFormat,
      s.instructions,
      s.customMethod,
      s.customHeaders,
      s.customBodyTemplate,
      text
    ]);
  }

  private fetchRemoteUrl(text: string, s: TtsSettingsPublic, o: ItemOptions): Promise<string> {
    const key = this.remoteKey(text, s, o);
    const hit = this.blobCache.get(key);
    if (hit) {
      this.blobCache.delete(key);
      this.blobCache.set(key, hit);
      return Promise.resolve(hit);
    }

    let entry = this.inflight.get(key);
    if (!entry) {
      const controller = new AbortController();
      const epoch = this.cacheEpoch;
      const promise = api
        .synthesizeTtsBlob(
          {
            text,
            voice: this.remoteVoice(s, o.voice),
            accent: o.accent ?? s.accent
          },
          controller.signal
        )
        .then((res) => {
          if (controller.signal.aborted || epoch !== this.cacheEpoch) {
            throw new DOMException('Aborted', 'AbortError');
          }
          const url = URL.createObjectURL(res.blob);
          this.blobCache.set(key, url);
          if (this.blobCache.size > MAX_CLIENT_AUDIO_CACHE) {
            const oldestKey = this.blobCache.keys().next().value;
            if (oldestKey !== undefined) {
              const oldUrl = this.blobCache.get(oldestKey);
              if (oldUrl) URL.revokeObjectURL(oldUrl);
              this.blobCache.delete(oldestKey);
            }
          }
          return url;
        });
      entry = { promise, controller };
      this.inflight.set(key, entry);
      promise.finally(() => {
        if (this.inflight.get(key) === entry) {
          this.inflight.delete(key);
        }
      }).catch(() => undefined);
    }
    return entry.promise;
  }

  private playUrl(url: string, seq: number, speed = 1.0): Promise<PlayResult> {
    return new Promise((resolve) => {
      if (this.seq !== seq) {
        resolve('cancelled');
        return;
      }
      const audio = new Audio(url);
      audio.preload = 'auto';
      this.playbackRate = clampSpeed(speed);
      applyAudioRate(audio, this.playbackRate);
      this.currentAudio = audio;
      let settled = false;
      const finish = (r: PlayResult) => {
        if (settled) return;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        if (this.currentAudio === audio) this.currentAudio = null;
        if (this.settleCurrent === finish) this.settleCurrent = null;
        resolve(r);
      };
      this.settleCurrent = finish;
      audio.onended = () => finish('ended');
      audio.onerror = () => finish(this.seq === seq ? 'error' : 'cancelled');
      audio.play().catch((err: unknown) => {
        if (this.seq !== seq) return finish('cancelled');
        finish(err instanceof DOMException && err.name === 'NotAllowedError' ? 'blocked' : 'error');
      });
    });
  }

  /* ---------------------------- Browser speech ---------------------------- */

  private async speakBrowser(
    text: string,
    s: TtsSettingsPublic,
    o: ItemOptions,
    seq: number
  ): Promise<PlayResult> {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.flashMessage({ error: '当前浏览器不支持内置语音，请在设置中改用 Fish Audio 或其他在线引擎' });
      return 'error';
    }
    const synth = window.speechSynthesis;
    synth.cancel();
    const voices = await waitForVoices();
    // Chrome drops speak() calls issued synchronously right after cancel()
    await sleep(70);
    if (this.seq !== seq) return 'cancelled';

    const accent = o.accent ?? s.accent;
    const voice = selectBestBrowserVoice(voices, accent, s.browserVoiceName);
    const rate = Math.min(2, Math.max(0.5, o.speed ?? s.speed ?? 0.95));
    const pitch = Math.min(1.3, Math.max(0.7, s.browserPitch ?? 1));

    for (const piece of splitForBrowser(text)) {
      const r = await this.speakUtterance(piece, voice, accent, rate, pitch, seq);
      if (r !== 'ended') return r;
    }
    return 'ended';
  }

  private speakUtterance(
    text: string,
    voice: SpeechSynthesisVoice | null,
    accent: TtsAccent,
    rate: number,
    pitch: number,
    seq: number
  ): Promise<PlayResult> {
    return new Promise((resolve) => {
      if (this.seq !== seq) {
        resolve('cancelled');
        return;
      }
      const synth = window.speechSynthesis;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = voice?.lang || accent;
      if (voice) u.voice = voice;
      u.rate = rate;
      u.pitch = pitch;

      const startedAt = Date.now();
      let settled = false;
      const finish = (r: PlayResult) => {
        if (settled) return;
        settled = true;
        window.clearInterval(watchdog);
        if (this.currentUtterance === u) this.currentUtterance = null;
        if (this.settleCurrent === finish) this.settleCurrent = null;
        resolve(r);
      };

      // Watchdog: some browsers never fire `onend` (or stall silently)
      const watchdog = window.setInterval(() => {
        if (this.seq !== seq) return finish('cancelled');
        const elapsed = Date.now() - startedAt;
        if (elapsed > 1800 && !synth.speaking && !synth.pending) finish('ended');
      }, 500);

      this.settleCurrent = finish;
      u.onend = () => finish('ended');
      u.onerror = (e) =>
        finish(e.error === 'interrupted' || e.error === 'canceled' ? 'cancelled' : 'error');

      // Keep a strong reference: Chrome may GC the utterance and drop onend
      this.currentUtterance = u;
      synth.speak(u);
      if (synth.paused) synth.resume();
    });
  }

  /* ------------------------------ Core player ----------------------------- */

  private async playItem(
    text: string,
    s: TtsSettingsPublic,
    o: ItemOptions,
    seq: number
  ): Promise<PlayResult> {
    if (s.provider === 'browser' || this.queueForceBrowser) {
      this.setState({ status: 'playing', providerUsed: 'browser' });
      return this.speakBrowser(text, s, o, seq);
    }

    this.setState({ status: 'loading', providerUsed: 'remote' });
    let url: string;
    try {
      url = await this.fetchRemoteUrl(text, s, o);
    } catch (err) {
      if (this.seq !== seq) return 'cancelled';
      const msg = err instanceof Error ? err.message : '在线语音合成失败';
      if (s.fallbackToBrowser) {
        if (this.queueItems.length > 0) this.queueForceBrowser = true;
        this.flashMessage({ notice: `在线语音不可用，已改用浏览器语音：${msg.slice(0, 80)}` }, 8000);
        this.setState({ status: 'playing', providerUsed: 'browser' });
        return this.speakBrowser(text, s, o, seq);
      }
      this.flashMessage({ error: msg }, 8000);
      return 'error';
    }

    if (this.seq !== seq) return 'cancelled';
    this.setState({ status: 'playing', providerUsed: 'remote' });
    const liveRate = o.speed !== undefined ? clampSpeed(o.speed) : this.playbackRate;
    const r = await this.playUrl(url, seq, liveRate);
    if (r === 'error' && s.fallbackToBrowser && this.seq === seq) {
      this.setState({ providerUsed: 'browser' });
      return this.speakBrowser(text, s, o, seq);
    }
    return r;
  }

  async speak(rawText: string, settings: TtsSettingsPublic, options: SpeakOptions = {}): Promise<void> {
    const text = rawText.replace(/\s+/g, ' ').trim();
    if (!text) return;

    const s = options.settingsOverride ?? settings;
    const id = options.id ?? text;

    if (options.toggle && this.state.status !== 'idle' && this.state.activeId === id && !this.state.queue) {
      this.stop();
      return;
    }

    this.stop();
    const seq = this.seq;
    this.playbackRate = clampSpeed(options.speedOverride ?? s.speed ?? 1.0);
    this.setState({ activeId: id, activeText: text, error: null, notice: null, queue: null });

    const r = await this.playItem(
      text,
      s,
      { speed: options.speedOverride, accent: options.accentOverride, voice: options.voiceOverride },
      seq
    );
    if (this.seq !== seq) return;
    if (r === 'blocked') this.flashMessage({ error: BLOCKED_MSG });
    this.setState({ status: 'idle', activeId: null, activeText: null, providerUsed: null });
  }

  playQueue(
    items: TtsQueueItem[],
    settings: TtsSettingsPublic,
    options: { label?: string; startIndex?: number } = {}
  ): void {
    const cleaned = items
      .map((it) => ({ id: it.id, text: it.text.replace(/\s+/g, ' ').trim() }))
      .filter((it) => it.text.length > 0);
    this.stop();
    if (cleaned.length === 0) return;
    this.queueItems = cleaned;
    this.queueIndex = Math.min(Math.max(0, options.startIndex ?? 0), cleaned.length - 1);
    this.queueLabel = options.label ?? '连续朗读';
    this.queueSettings = settings;
    this.playbackRate = clampSpeed(settings.speed ?? 1.0);
    this.queueForceBrowser = false;
    void this.runQueue();
  }

  updateQueueSettings(settings: TtsSettingsPublic): void {
    this.playbackRate = clampSpeed(settings.speed);
    if (this.queueItems.length > 0) {
      this.queueSettings = settings;
    }
    if (this.currentAudio) {
      applyAudioRate(this.currentAudio, this.playbackRate);
    }
  }

  private async runQueue(): Promise<void> {
    const seq = this.seq;
    while (this.queueIndex < this.queueItems.length) {
      if (this.seq !== seq || !this.queueSettings) return;
      const s = this.queueSettings;
      const item = this.queueItems[this.queueIndex];
      this.setState({
        activeId: item.id,
        activeText: item.text,
        error: null,
        queue: { label: this.queueLabel, index: this.queueIndex, total: this.queueItems.length }
      });

      // Prefetch upcoming sentences for gapless remote playback
      if (s.provider !== 'browser' && !this.queueForceBrowser) {
        for (const ahead of this.queueItems.slice(this.queueIndex + 1, this.queueIndex + 3)) {
          this.fetchRemoteUrl(ahead.text, s, {}).catch(() => undefined);
        }
      }

      const r = await this.playItem(item.text, s, {}, seq);
      if (this.seq !== seq) return;
      if (r === 'blocked') {
        this.setState({ status: 'paused', error: BLOCKED_MSG });
        return;
      }
      if (r === 'error' && !s.fallbackToBrowser) {
        this.setState({ status: 'paused' });
        return;
      }
      this.queueIndex += 1;
    }

    if (this.seq !== seq) return;
    const label = this.queueLabel;
    this.stop();
    this.flashMessage({ notice: `「${label}」朗读完毕` }, 3500);
  }

  pause(): void {
    if (this.queueItems.length > 0 && (this.state.status === 'playing' || this.state.status === 'loading')) {
      this.cancelCurrent();
      this.setState({ status: 'paused' });
      return;
    }
    if (this.currentAudio && this.state.status === 'playing') {
      this.currentAudio.pause();
      this.singlePaused = true;
      this.setState({ status: 'paused' });
      return;
    }
    this.stop();
  }

  resume(): void {
    if (this.queueItems.length > 0 && this.state.status === 'paused') {
      this.cancelCurrent();
      this.setState({ error: null });
      void this.runQueue();
      return;
    }
    if (this.singlePaused && this.currentAudio) {
      const audio = this.currentAudio;
      this.singlePaused = false;
      this.setState({ status: 'playing' });
      void audio.play().catch(() => {
        if (this.currentAudio === audio) {
          this.singlePaused = true;
          this.setState({ status: 'paused' });
        }
        this.flashMessage({ error: BLOCKED_MSG });
      });
    }
  }

  togglePause(): void {
    if (this.state.status === 'paused') this.resume();
    else this.pause();
  }

  jumpTo(index: number): void {
    if (this.queueItems.length === 0) return;
    if (index < 0 || index >= this.queueItems.length) return;
    this.cancelCurrent();
    this.queueIndex = index;
    void this.runQueue();
  }

  next(): void {
    if (this.queueItems.length === 0) return;
    if (this.queueIndex + 1 >= this.queueItems.length) {
      this.stop();
      return;
    }
    this.jumpTo(this.queueIndex + 1);
  }

  prev(): void {
    if (this.queueItems.length === 0) return;
    this.jumpTo(Math.max(0, this.queueIndex - 1));
  }

  async playBase64Audio(
    base64: string,
    contentType = 'audio/mpeg',
    id = '__tts_preview__',
    speed = 1.0
  ): Promise<void> {
    this.stop();
    const seq = this.seq;
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: contentType }));
    this.playbackRate = clampSpeed(speed);
    this.setState({ status: 'playing', activeId: id, activeText: '试听', providerUsed: 'remote' });
    const r = await this.playUrl(url, seq, this.playbackRate);
    URL.revokeObjectURL(url);
    if (this.seq !== seq) return;
    if (r === 'blocked') this.flashMessage({ error: BLOCKED_MSG });
    this.setState({ status: 'idle', activeId: null, activeText: null, providerUsed: null });
  }

  /** Plays an external audio URL (e.g. Fish Audio voice sample) — free, no synthesis */
  async playExternalUrl(url: string, id: string, label = '音色示例'): Promise<void> {
    if (this.state.activeId === id && this.state.status !== 'idle') {
      this.stop();
      return;
    }
    this.stop();
    const seq = this.seq;
    this.setState({ status: 'loading', activeId: id, activeText: label, providerUsed: 'remote' });
    const r = await this.playUrl(url, seq);
    if (this.seq !== seq) return;
    if (r === 'error') this.flashMessage({ error: '示例音频加载失败，可直接点「合成试听」' });
    if (r === 'blocked') this.flashMessage({ error: BLOCKED_MSG });
    this.setState({ status: 'idle', activeId: null, activeText: null, providerUsed: null });
  }

  /** Marks state as loading for an arbitrary preview id (used while waiting on test synthesis) */
  markPreviewLoading(id: string, label: string): void {
    this.stop();
    this.setState({ status: 'loading', activeId: id, activeText: label, providerUsed: 'remote' });
  }

  clearPreviewLoading(id: string): void {
    if (this.state.activeId === id && this.state.status === 'loading') {
      this.setState({ status: 'idle', activeId: null, activeText: null, providerUsed: null });
    }
  }

  reportError(message: string): void {
    this.flashMessage({ error: message }, 8000);
  }
}

export const ttsPlayer = new TtsController();

/* -------------------------------------------------------------------------- */
/*                                   Hooks                                    */
/* -------------------------------------------------------------------------- */

export function useTtsState(): TtsPlaybackState {
  return useSyncExternalStore(ttsPlayer.subscribe, ttsPlayer.getSnapshot);
}

export function useBrowserVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => getEnglishBrowserVoices());

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    const sync = () => setVoices(getEnglishBrowserVoices());
    sync();
    synth.addEventListener?.('voiceschanged', sync);
    // Some Chromium builds populate voices lazily without firing the event
    const retry = window.setTimeout(sync, 800);
    return () => {
      synth.removeEventListener?.('voiceschanged', sync);
      window.clearTimeout(retry);
    };
  }, []);

  return voices;
}

export function useTtsPlayer() {
  const state = useTtsState();
  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: api.getSettings,
    staleTime: 60_000
  });

  const ttsSettings = settingsQuery.data?.tts ?? DEFAULT_TTS_SETTINGS;

  const speak = useCallback(
    (text: string, options?: SpeakOptions) => {
      void ttsPlayer.speak(text, ttsSettings, options);
    },
    [ttsSettings]
  );

  const playQueue = useCallback(
    (items: TtsQueueItem[], options?: { label?: string; startIndex?: number; settings?: TtsSettingsPublic }) => {
      ttsPlayer.playQueue(items, options?.settings ?? ttsSettings, options);
    },
    [ttsSettings]
  );

  const stop = useCallback(() => ttsPlayer.stop(), []);

  return {
    state,
    ttsSettings,
    speak,
    playQueue,
    stop,
    pause: useCallback(() => ttsPlayer.pause(), []),
    resume: useCallback(() => ttsPlayer.resume(), []),
    togglePause: useCallback(() => ttsPlayer.togglePause(), []),
    next: useCallback(() => ttsPlayer.next(), []),
    prev: useCallback(() => ttsPlayer.prev(), []),
    jumpTo: useCallback((i: number) => ttsPlayer.jumpTo(i), []),
    updateQueueSettings: useCallback((s: TtsSettingsPublic) => ttsPlayer.updateQueueSettings(s), [])
  };
}
