/** Unknown-tolerant `sources.json` reading — sources-and-evidence.md §2.2. */

import type { Source, SourceAnnotation } from './model.js';

export interface UnreadableEntry {
  readonly index: number;
  readonly value: unknown;
  readonly reason: string;
}

export type ParseSourcesResult =
  | {
      readonly ok: true;
      readonly declined: false;
      readonly root: Record<string, unknown>;
      readonly sources: readonly Source[];
      readonly annotations: readonly SourceAnnotation[];
      readonly unreadableSources: readonly UnreadableEntry[];
      readonly unreadableAnnotations: readonly UnreadableEntry[];
      readonly serialize: () => string;
    }
  | { readonly ok: false; readonly declined: true; readonly reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validSource(value: unknown): value is Source {
  if (!isRecord(value)) return false;
  return typeof value['id'] === 'string'
    && typeof value['kind'] === 'string'
    && typeof value['title'] === 'string'
    && isRecord(value['origin'])
    && typeof value['addedAt'] === 'string'
    && typeof value['updatedAt'] === 'string';
}

function validAnnotation(value: unknown): value is SourceAnnotation {
  if (!isRecord(value)) return false;
  return typeof value['id'] === 'string'
    && typeof value['sourceId'] === 'string'
    && (value['kind'] === 'highlight' || value['kind'] === 'citation')
    && isRecord(value['anchor'])
    && typeof value['createdAt'] === 'string'
    && typeof value['updatedAt'] === 'string';
}

function readEntries<T>(value: unknown, valid: (entry: unknown) => entry is T): { entries: T[]; unreadable: UnreadableEntry[]; list: unknown[] } {
  const list = Array.isArray(value) ? value : [];
  const entries: T[] = [];
  const unreadable: UnreadableEntry[] = [];
  list.forEach((entry, index) => {
    if (valid(entry)) entries.push(entry);
    else unreadable.push({ index, value: entry, reason: 'the entry is not one this build can read' });
  });
  return { entries, unreadable, list };
}

/** Parse the shelf without dropping anything: unknown fields and unreadable entries stay in the root object. */
export function parseSourcesFile(text: string): ParseSourcesResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, declined: true, reason: 'the file is not JSON' };
  }
  if (!isRecord(value) || value['version'] !== 1) return { ok: false, declined: true, reason: 'the file is not a version-1 sources file' };
  const sources = readEntries(value['sources'], validSource);
  const annotations = readEntries(value['annotations'], validAnnotation);
  return {
    ok: true,
    declined: false,
    root: value,
    sources: sources.entries,
    annotations: annotations.entries,
    unreadableSources: sources.unreadable,
    unreadableAnnotations: annotations.unreadable,
    serialize: () => JSON.stringify(value),
  };
}

export function emptySourcesFile(): { version: 1; sources: never[]; annotations: never[] } {
  return { version: 1, sources: [], annotations: [] };
}
