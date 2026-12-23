/**
 * This browser's local storage, where the choices made before the first paint live (the interface, the theme, the skin and Modern's
 * preferences). Every access is guarded: a private window or blocked site data throws, and a store that fails only loses the memory.
 */

/** The browser's local storage, or `null` where it cannot be reached. */
export function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The value kept under `key`, or `null` when there is none or the store cannot be read. */
export function readKey(store: Pick<Storage, 'getItem'> | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Keeps `value` under `key`, or removes the key for `null`. Whether the store kept it. */
export function writeKey(store: Pick<Storage, 'setItem' | 'removeItem'> | null, key: string, value: string | null): boolean {
  if (store === null) return false;
  try {
    if (value === null) store.removeItem(key);
    else store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
