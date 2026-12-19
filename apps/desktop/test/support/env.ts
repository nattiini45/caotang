/**
 * The page globals and storage the app's modules reach for, in the node environment. Each `setup*` in this folder registers
 * `beforeEach`/`afterEach` hooks for the file that calls it (they are not named `use*`: the hooks lint would read a top-level
 * call as a misplaced React hook). Vitest runs after-hooks in reverse order of registration, so a `setup*` called before a
 * file's own hooks tears down after them.
 */
import { afterEach, beforeEach, vi } from 'vitest';

/** The page globals an app module listens on when it runs in the node environment: two bare event targets. */
function nodeDom(): Record<string, unknown> {
  return { document: new EventTarget(), window: new EventTarget() };
}

/** Stubs page globals before each case (by default `document` and `window` as bare event targets) and unstubs every global after. */
export function setupNodeDom(globals: () => Record<string, unknown> = nodeDom): void {
  beforeEach(() => {
    for (const [name, value] of Object.entries(globals())) vi.stubGlobal(name, value);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
}

/** Stubs `document` and `window` as bare event targets now, for a case or fixture that sets up its own globals. */
export function stubNodeDom(): void {
  for (const [name, value] of Object.entries(nodeDom())) vi.stubGlobal(name, value);
}

/** A `Storage` kept in a map, seeded with `initial`; `data` is the map, for a case that reads what was written. */
export function memoryStorage(initial: Readonly<Record<string, string>> = {}): Storage & { readonly data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  };
}
