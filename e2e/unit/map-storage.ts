import type { UnsentStorage } from '../../apps/desktop/src/app/unsent-copy.js';

/**
 * The browser's local storage, kept in a map the test can read. `broken` makes every write and removal throw, as a full quota or a
 * blocked storage does; `readBroken` makes every read throw, as a privacy mode can. Not a spec file: it is imported.
 */
export interface MapStorage extends UnsentStorage {
  readonly rows: Map<string, string>;
  broken: boolean;
  readBroken: boolean;
}

export function mapStorage(): MapStorage {
  const rows = new Map<string, string>();
  const storage: MapStorage = {
    rows,
    broken: false,
    readBroken: false,
    get length(): number {
      return rows.size;
    },
    key(index: number): string | null {
      return [...rows.keys()][index] ?? null;
    },
    getItem(key: string): string | null {
      if (storage.readBroken) throw new Error('storage is blocked');
      return rows.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      if (storage.broken) throw new Error('quota exceeded');
      rows.set(key, String(value));
    },
    removeItem(key: string): void {
      if (storage.broken) throw new Error('storage is blocked');
      rows.delete(key);
    },
  };
  return storage;
}
