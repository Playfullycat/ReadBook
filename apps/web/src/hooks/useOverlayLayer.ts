import { useEffect, useRef } from 'react';

interface OverlayEntry {
  id: number;
  getOnDismiss: () => () => void;
}

const activeOverlayStack: OverlayEntry[] = [];
const scrollLockedIds = new Set<number>();
let savedBodyOverflow = '';
let nextOverlayId = 1;
let listenerAttached = false;

function handleGlobalKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  if (activeOverlayStack.length === 0) return;
  const topmost = activeOverlayStack[activeOverlayStack.length - 1];
  e.preventDefault();
  e.stopPropagation();
  topmost.getOnDismiss()();
}

function ensureKeyListener(): void {
  if (typeof window === 'undefined') return;
  if (!listenerAttached && activeOverlayStack.length > 0) {
    window.addEventListener('keydown', handleGlobalKeyDown);
    listenerAttached = true;
  } else if (listenerAttached && activeOverlayStack.length === 0) {
    window.removeEventListener('keydown', handleGlobalKeyDown);
    listenerAttached = false;
  }
}

function acquireScrollLock(id: number): void {
  if (typeof document === 'undefined') return;
  if (scrollLockedIds.size === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  scrollLockedIds.add(id);
}

function releaseScrollLock(id: number): void {
  if (typeof document === 'undefined') return;
  if (!scrollLockedIds.delete(id)) return;
  if (scrollLockedIds.size === 0) {
    document.body.style.overflow = savedBodyOverflow;
  }
}

export function useOverlayLayer(
  active: boolean,
  onDismiss: () => void,
  options?: { lockScroll?: boolean }
): void {
  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  const lockScroll = Boolean(options?.lockScroll);

  useEffect(() => {
    if (!active) return;
    const id = nextOverlayId++;
    const entry: OverlayEntry = {
      id,
      getOnDismiss: () => onDismissRef.current
    };
    activeOverlayStack.push(entry);
    ensureKeyListener();
    if (lockScroll) {
      acquireScrollLock(id);
    }

    return () => {
      const idx = activeOverlayStack.findIndex((item) => item.id === id);
      if (idx >= 0) {
        activeOverlayStack.splice(idx, 1);
      }
      ensureKeyListener();
      if (lockScroll) {
        releaseScrollLock(id);
      }
    };
  }, [active, lockScroll]);
}
