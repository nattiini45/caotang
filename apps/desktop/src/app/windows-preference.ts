/**
 * The Modern interface's **Windows** switch (window-manager.md §12, decision W1): Settings › Appearance › Modern interface. On, Modern
 * arranges its regions as windows on the stage; off, Modern is exactly as before. Classic never reads it. Kept in this browser's local
 * storage as `caotang.modern.windows` (`'on'` or no key), every access guarded: a store that fails only loses the memory.
 */

export const WINDOWS_KEY = 'caotang.modern.windows';

export type WindowsStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function local(): WindowsStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readWindows(store: WindowsStore | null = local()): boolean {
  try {
    return store?.getItem(WINDOWS_KEY) === 'on';
  } catch {
    return false;
  }
}

let current: boolean | null = null;
const listeners = new Set<() => void>();

export function currentWindows(): boolean {
  current ??= readWindows();
  return current;
}

export function subscribeWindows(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Turns the switch on or off for this visit and keeps it when the store allows. */
export function setWindows(on: boolean, store: WindowsStore | null = local()): void {
  try {
    if (on) store?.setItem(WINDOWS_KEY, 'on');
    else store?.removeItem(WINDOWS_KEY);
  } catch {
    // Not kept: the switch applies to this visit only.
  }
  if (current === on) return;
  current = on;
  for (const listener of listeners) listener();
}
