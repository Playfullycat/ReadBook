import { useSyncExternalStore } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export type PwaPlatform = 'ios' | 'macos-safari' | 'chromium' | 'other';

export interface PwaState {
  isStandalone: boolean;
  canNativePrompt: boolean;
  justInstalled: boolean;
  platform: PwaPlatform;
  isSecureContext: boolean;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let justInstalled = false;
let initialized = false;
const listeners = new Set<() => void>();

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  if (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: minimal-ui)').matches ||
    window.matchMedia?.('(display-mode: window-controls-overlay)').matches
  ) {
    return true;
  }
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true;
}

function detectPlatform(): PwaPlatform {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  const isIPadOS = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  if (/iPad|iPhone|iPod/i.test(ua) || isIPadOS) {
    return 'ios';
  }
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Brave/i.test(ua);
  if (isSafari && /Mac/i.test(ua)) {
    return 'macos-safari';
  }
  if (/Chrome|Chromium|Edg|Brave|OPR/i.test(ua)) {
    return 'chromium';
  }
  return 'other';
}

let cachedSnapshot: PwaState = {
  isStandalone: detectStandalone(),
  canNativePrompt: false,
  justInstalled: false,
  platform: detectPlatform(),
  isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true
};

function recomputeSnapshot(): void {
  const next: PwaState = {
    isStandalone: detectStandalone(),
    canNativePrompt: deferredPrompt !== null,
    justInstalled,
    platform: detectPlatform(),
    isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true
  };
  if (
    next.isStandalone === cachedSnapshot.isStandalone &&
    next.canNativePrompt === cachedSnapshot.canNativePrompt &&
    next.justInstalled === cachedSnapshot.justInstalled &&
    next.platform === cachedSnapshot.platform &&
    next.isSecureContext === cachedSnapshot.isSecureContext
  ) {
    return;
  }
  cachedSnapshot = next;
  for (const listener of listeners) {
    listener();
  }
}

export function initPwa(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    // Prevent default mini-infobar and keep event for one-click install button
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    recomputeSnapshot();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    justInstalled = true;
    recomputeSnapshot();
  });

  for (const query of [
    '(display-mode: standalone)',
    '(display-mode: minimal-ui)',
    '(display-mode: window-controls-overlay)'
  ]) {
    const media = window.matchMedia?.(query);
    if (media?.addEventListener) {
      media.addEventListener('change', () => recomputeSnapshot());
    }
  }

  if ('serviceWorker' in navigator) {
    const register = () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // Ignore SW registration errors on restricted webviews
      });
    };
    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
    }
  }

  recomputeSnapshot();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): PwaState {
  return cachedSnapshot;
}

export function usePwaInstall(): PwaState & {
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
} {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const promptInstall = async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredPrompt) return 'unavailable';
    const current = deferredPrompt;
    try {
      await current.prompt();
      const choice = await current.userChoice;
      if (choice.outcome === 'accepted') {
        deferredPrompt = null;
        justInstalled = true;
      } else {
        deferredPrompt = null;
      }
      recomputeSnapshot();
      return choice.outcome;
    } catch {
      deferredPrompt = null;
      recomputeSnapshot();
      return 'unavailable';
    }
  };

  return {
    ...state,
    promptInstall
  };
}
