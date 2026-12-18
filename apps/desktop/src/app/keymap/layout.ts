/**
 * The keyboard layout store a shell reads through `useSyncExternalStore`: the browser's `navigator.keyboard` layout map,
 * refreshed on `layoutchange`, and an empty snapshot where the browser has none. Part of the keyboard map (keymap.ts); the
 * labels that read it are in labels.ts.
 */
import type { KeyboardLayoutMap } from './labels.js';

/** The part of `navigator.keyboard` this module reads. Chromium only; every member may be absent or throw. */
export interface KeyboardSource {
  getLayoutMap?: () => Promise<KeyboardLayoutMap>;
  addEventListener?: (type: 'layoutchange', listener: () => void) => void;
  removeEventListener?: (type: 'layoutchange', listener: () => void) => void;
}

/**
 * The current keyboard layout, shaped for `useSyncExternalStore(store.subscribe, store.snapshot)`.
 *
 * Mount-safe: nothing is read until the first subscriber, a read that fails leaves the snapshot `null` (labels keep the
 * Latin letters), a read that resolves after the last unsubscribe is dropped, and the layout is read again on
 * `layoutchange` so a writer switching input language sees the labels follow.
 */
export interface KeyboardLayoutStore {
  snapshot(): KeyboardLayoutMap | null;
  subscribe(listener: () => void): () => void;
}

export function createKeyboardLayoutStore(source: () => KeyboardSource | undefined): KeyboardLayoutStore {
  let layout: KeyboardLayoutMap | null = null;
  let generation = 0;
  const listeners = new Set<() => void>();

  const refresh = (): void => {
    const keyboard = source();
    if (keyboard?.getLayoutMap === undefined) return;
    const requested = generation;
    let pending: Promise<KeyboardLayoutMap>;
    try {
      pending = keyboard.getLayoutMap();
    } catch {
      return;
    }
    pending.then(
      (map) => {
        if (requested !== generation) return;
        layout = map;
        for (const listener of [...listeners]) listener();
      },
      () => undefined,
    );
  };

  return {
    snapshot: () => layout,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        source()?.addEventListener?.('layoutchange', refresh);
        refresh();
      } else if (layout !== null) {
        queueMicrotask(listener);
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        generation += 1;
        source()?.removeEventListener?.('layoutchange', refresh);
      };
    },
  };
}

/** The store over the browser's own `navigator.keyboard`; an empty one wherever that does not exist. */
export const keyboardLayoutStore: KeyboardLayoutStore = createKeyboardLayoutStore(() =>
  typeof navigator === 'undefined' ? undefined : (navigator as { keyboard?: KeyboardSource }).keyboard,
);
