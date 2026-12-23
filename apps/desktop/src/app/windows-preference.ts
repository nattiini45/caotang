/**
 * The Modern interface's **Windows** switch (window-manager.md §12, decision W1): Settings › Appearance › Modern interface. On, Modern
 * arranges its regions as windows on the stage; off, Modern is exactly as before. Classic never reads it. Kept in this browser's local
 * storage as `caotang.modern.windows` (`'on'` or no key), every access guarded: a store that fails only loses the memory.
 */

import { localStore, readKey, writeKey } from './local-store.js';

export const WINDOWS_KEY = 'caotang.modern.windows';

export type WindowsStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function readWindows(store: WindowsStore | null = localStore()): boolean {
  return readKey(store, WINDOWS_KEY) === 'on';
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
export function setWindows(on: boolean, store: WindowsStore | null = localStore()): void {
  // Not kept, the switch applies to this visit only.
  writeKey(store, WINDOWS_KEY, on ? 'on' : null);
  if (current === on) return;
  current = on;
  for (const listener of listeners) listener();
}
