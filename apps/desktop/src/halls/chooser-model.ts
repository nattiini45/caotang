/**
 * The chooser's data ([halls.md §5.3](../../../docs/architecture/halls.md)): `halls/index.json`, fetched once per session and read with
 * `packages/halls`. The reader comes in with the chooser chunk, so a writer who never opens New project downloads neither.
 */
import { parseHallDefinition, parseHallIndex, type HallDefinition, type HallIndexEntry } from '@caotang/halls';

let index: Promise<readonly HallIndexEntry[]> | undefined;

const INDEX_URL = 'halls/index.json';

/** The chooser's list; an empty list when the index is missing or will not read, which the chooser says in one sentence. */
export function hallIndex(): Promise<readonly HallIndexEntry[]> {
  if (index !== undefined) return index;
  index = (async () => {
    try {
      const response = await fetch(new URL(INDEX_URL, document.baseURI).href);
      if (!response.ok) return [];
      const read = parseHallIndex(await response.json());
      return read.ok ? read.value : [];
    } catch {
      return [];
    }
  })();
  return index;
}

const definitions = new Map<string, Promise<HallDefinition | undefined>>();

/** One definition, fetched when the writer picks that hall; a refusal or a missing file is `undefined`. */
export function hallDefinition(url: string): Promise<HallDefinition | undefined> {
  const held = definitions.get(url);
  if (held !== undefined) return held;
  const loading = (async () => {
    try {
      const response = await fetch(new URL(`halls/${url}`, document.baseURI).href);
      if (!response.ok) return undefined;
      const read = parseHallDefinition(await response.json());
      return read.ok ? read.value : undefined;
    } catch {
      return undefined;
    }
  })();
  definitions.set(url, loading);
  return loading;
}

/** What the writer picked: a hall, and a starter inside it (absent means the hall's default). */
export interface HallChoice {
  readonly hallId: string;
  readonly starterId?: string;
}
