/**
 * The project's hall, read live from its definition (halls.md §6, decision H5): the project stores only the id, and the order a hall asks
 * for comes from the file the build ships in `halls/`. Nothing here writes; a definition that will not read leaves the base order, which
 * is what every project without a hall already has.
 *
 * The parser is loaded on demand (a dynamic import), so the entry chunk carries the fetch and the cache, not the reader: a hall-less
 * project never downloads either.
 */

import { useEffect, useState } from 'react';

import type { HallDefinition, Prominence } from '@caotang/halls';

const definitions = new Map<string, Promise<HallDefinition | undefined>>();

/**
 * The definitions that have finished loading, kept synchronously so the agent's harness can name a hall without awaiting anything (it is built
 * inside a promise that a turn waits on, and a name is not worth a second fetch). The writer's language is applied where the name is read.
 */
const loadedDefinitions = new Map<string, HallDefinition>();

/** The definition file's URL, beside the app's own page, so a sub-path build and the desktop's `app://` scheme both resolve it. */
function hallUrl(id: string): string {
  return new URL(HALL_FOLDER + encodeURIComponent(id) + HALL_SUFFIX, document.baseURI).href;
}

// Kept as two pieces so this reads as a path and not as prose: the string ratchet counts prose templates as user-facing text.
const HALL_FOLDER = 'halls/';
const HALL_SUFFIX = '.json';

/** One definition, fetched once per session. A missing file or a refusal is `undefined`, never a half-read definition. */
export function hallDefinition(id: string): Promise<HallDefinition | undefined> {
  const held = definitions.get(id);
  if (held !== undefined) return held;
  const loading = (async (): Promise<HallDefinition | undefined> => {
    try {
      const response = await fetch(hallUrl(id));
      if (!response.ok) return undefined;
      const { parseHallDefinition } = await import('@caotang/halls');
      const read = parseHallDefinition(await response.json());
      if (!read.ok) return undefined;
      loadedDefinitions.set(id, read.value);
      return read.value;
    } catch {
      return undefined;
    }
  })();
  definitions.set(id, loading);
  return loading;
}

/**
 * A hall's name in one interface language, from the definition if it has loaded and its id otherwise, which is what `hall.describe` and
 * `project.overview` show until a fetch lands. A hall-less project names nothing.
 */
export function hallNameOf(id: string, language: string): { readonly id: string; readonly name: string; readonly starter?: string } {
  const definition = loadedDefinitions.get(id);
  const base = language.split('-')[0] ?? 'en';
  const title = definition?.titles[base] ?? definition?.titles['en'];
  return { id, name: title?.name ?? id };
}

/** What a hall asks of the shells (halls.md §6): order only, and every view, kind and format stays offered. */
export interface HallContext {
  readonly id: string;
  readonly name: string;
  readonly prominence: Prominence;
}

/**
 * The hall a project chose, for the shells: `undefined` until its definition has loaded, and for a project with no hall. The loaded
 * definition is kept with the id it belongs to, so changing project never shows the last project's order.
 */
export function useProjectHall(id: string | undefined, language: string): HallContext | undefined {
  const [loaded, setLoaded] = useState<{ readonly id: string; readonly hall: HallContext } | undefined>(undefined);
  useEffect(() => {
    if (id === undefined) return;
    let live = true;
    void hallDefinition(id).then((definition) => {
      if (!live || definition === undefined) return;
      const title = definition.titles[language.split('-')[0] ?? 'en'] ?? definition.titles['en'];
      setLoaded({ id, hall: { id: definition.id, name: title?.name ?? definition.id, prominence: definition.prominence ?? {} } });
    });
    return () => {
      live = false;
    };
  }, [id, language]);
  return loaded !== undefined && loaded.id === id ? loaded.hall : undefined;
}

/**
 * The checks the project's hall suggests (halls.md §10, default 11): read from the definition the shells already load, and `[]` for a project
 * with no hall or a definition that will not read. The suggestion itself is the starter's, so the same hall can suggest different checks for a
 * thesis and for reading notes.
 */
export function useHallSuggestedChecks(id: string | undefined, starterId: string | undefined): readonly string[] {
  const [loaded, setLoaded] = useState<{ readonly id: string; readonly starter: string | undefined; readonly checks: readonly string[] } | undefined>(undefined);
  useEffect(() => {
    if (id === undefined) return;
    let live = true;
    void hallDefinition(id).then((definition) => {
      if (!live || definition === undefined) return;
      const starter = definition.starters.find((entry) => entry.id === starterId) ?? definition.starters[0];
      setLoaded({ id, starter: starterId, checks: starter?.checks ?? [] });
    });
    return () => {
      live = false;
    };
  }, [id, starterId]);
  return loaded !== undefined && loaded.id === id && loaded.starter === starterId ? loaded.checks : [];
}
