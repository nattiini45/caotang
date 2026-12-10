/**
 * A view preference of this browser kept as one local storage key (the binder's pin, Scene info's **Keep open**): on while the key
 * holds its value, off with no key. A store that cannot be read reads as off; one that refuses a write only loses the memory, so the
 * switch still holds for this visit.
 */

/** The part of `Storage` a flag uses. */
export type FlagStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function local(): FlagStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readFlag(key: string, value: string, store: FlagStore | null = local()): boolean {
  try {
    return store?.getItem(key) === value;
  } catch {
    return false;
  }
}

export function writeFlag(key: string, value: string, on: boolean, store: FlagStore | null = local()): void {
  try {
    if (on) store?.setItem(key, value);
    else store?.removeItem(key);
  } catch {
    // Not kept: the switch applies to this visit only.
  }
}
