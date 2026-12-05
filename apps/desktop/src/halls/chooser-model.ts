/**
 * The chooser's data ([halls.md §5.3](../../../docs/architecture/halls.md)): `halls/index.json` for the list, and the project's own
 * definition reader for a hall the writer picks. Both are fetched files, never imports, so no definition is in any chunk and nothing is
 * downloaded until the writer opens New project or the project already has a hall.
 */
import { parseHallIndex, type HallIndexEntry } from '@caotang/halls';

import { hallDefinition } from '../app/hall-model.js';

export { hallDefinition };

let index: Promise<readonly HallIndexEntry[]> | undefined;

const INDEX_URL = 'halls/index.json';

/**
 * The chooser's list; an empty list when the index is missing or will not read, which the chooser says in one sentence. Only a read
 * that worked is kept: a request that failed or answered with a file this build refuses is fetched again on the next open, so a
 * dropped request or an update in progress does not take the halls away for the rest of the session.
 */
export function hallIndex(): Promise<readonly HallIndexEntry[]> {
  if (index !== undefined) return index;
  const loading = (async () => {
    try {
      const response = await fetch(new URL(INDEX_URL, document.baseURI).href);
      if (!response.ok) return undefined;
      const read = parseHallIndex(await response.json());
      return read.ok ? read.value : undefined;
    } catch {
      return undefined;
    }
  })().then((list) => {
    if (list === undefined) index = undefined;
    return list ?? [];
  });
  index = loading;
  return loading;
}

/** What the writer picked: a hall, and a starter inside it (absent means the hall's default). */
export interface HallChoice {
  readonly hallId: string;
  readonly starterId?: string;
}
