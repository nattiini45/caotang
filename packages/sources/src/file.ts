/** Unknown-tolerant `sources.json` reading — sources-and-evidence.md §2.2. */

import { ANNOTATION_ID_PATTERN, SOURCE_ID_PATTERN, type Source, type SourceAnnotation, type SourceAddress, type SourceAnchor } from './model.js';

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
  | { readonly ok: false; readonly declined: true; readonly reason: string; readonly code: 'not-json' | 'foreign' | 'newer-format'; readonly formatVersion?: unknown };

const SOURCE_KINDS = new Set(['pdf', 'html', 'epub', 'rtf', 'text', 'docx', 'odt', 'reference']);
const ORIGIN_VIAS = new Set(['file', 'drop', 'import', 'manual']);
const ANNOTATION_ORIGINS = new Set(['writer', 'agent']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function validAddress(value: unknown): value is SourceAddress {
  if (!isRecord(value)) return false;
  if ('page' in value) return typeof value['page'] === 'number' && Number.isInteger(value['page']) && value['page'] >= 0;
  return typeof value['block'] === 'string' && value['block'] !== '';
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function optionalCount(value: unknown): boolean {
  return value === undefined || (finiteNumber(value) && Number.isInteger(value) && value >= 0);
}

function validTextInfo(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return typeof value['extractor'] === 'string'
    && typeof value['sha256'] === 'string'
    && typeof value['extractedAt'] === 'string'
    && optionalCount(value['pages'])
    && optionalCount(value['blocks'])
    && optionalString(value['artifact']);
}

function validRects(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((rect) => isRecord(rect)
    && finiteNumber(rect['x'])
    && finiteNumber(rect['y'])
    && finiteNumber(rect['w'])
    && finiteNumber(rect['h'])));
}

function validAnchor(value: unknown): value is SourceAnchor {
  if (!isRecord(value)) return false;
  return validAddress(value['address'])
    && typeof value['from'] === 'number'
    && Number.isInteger(value['from'])
    && value['from'] >= 0
    && typeof value['to'] === 'number'
    && Number.isInteger(value['to'])
    && value['to'] >= value['from']
    && typeof value['exact'] === 'string'
    && typeof value['prefix'] === 'string'
    && typeof value['suffix'] === 'string'
    && typeof value['sourceSha'] === 'string'
    && typeof value['textSha'] === 'string'
    && validRects(value['rects']);
}

function validSource(value: unknown): value is Source {
  if (!isRecord(value)) return false;
  const origin = value['origin'];
  return typeof value['id'] === 'string'
    && SOURCE_ID_PATTERN.test(value['id'])
    && typeof value['kind'] === 'string'
    && SOURCE_KINDS.has(value['kind'])
    && typeof value['title'] === 'string'
    && isRecord(origin)
    && typeof origin['importedAt'] === 'string'
    && typeof origin['via'] === 'string'
    && ORIGIN_VIAS.has(origin['via'])
    && optionalString(origin['url'])
    && optionalString(origin['fileName'])
    && typeof value['addedAt'] === 'string'
    && typeof value['updatedAt'] === 'string'
    && optionalString(value['file'])
    && optionalString(value['sha256'])
    && optionalString(value['limitation'])
    && optionalString(value['bibliographyKey'])
    && (value['text'] === undefined || validTextInfo(value['text']))
    && (value['bytes'] === undefined || (finiteNumber(value['bytes']) && value['bytes'] >= 0))
    && (value['year'] === undefined || (finiteNumber(value['year']) && Number.isInteger(value['year'])))
    && (value['authors'] === undefined || (Array.isArray(value['authors']) && value['authors'].every((author) => typeof author === 'string')))
    && (value['tags'] === undefined || (Array.isArray(value['tags']) && value['tags'].every((tag) => typeof tag === 'string')));
}

function validAnnotation(value: unknown): value is SourceAnnotation {
  if (!isRecord(value)) return false;
  return typeof value['id'] === 'string'
    && ANNOTATION_ID_PATTERN.test(value['id'])
    && typeof value['sourceId'] === 'string'
    && SOURCE_ID_PATTERN.test(value['sourceId'])
    && (value['kind'] === 'highlight' || value['kind'] === 'citation')
    && validAnchor(value['anchor'])
    && typeof value['origin'] === 'string'
    && ANNOTATION_ORIGINS.has(value['origin'])
    && optionalString(value['note'])
    && (value['tags'] === undefined || (Array.isArray(value['tags']) && value['tags'].every((tag) => typeof tag === 'string')))
    && typeof value['createdAt'] === 'string'
    && typeof value['updatedAt'] === 'string';
}

function readEntries<T>(value: unknown, valid: (entry: unknown) => entry is T): { entries: T[]; unreadable: UnreadableEntry[]; list: unknown[] } {
  const list = Array.isArray(value) ? value : [];
  const nonArray = value !== undefined && !Array.isArray(value);
  const entries: T[] = [];
  const unreadable: UnreadableEntry[] = [];
  if (nonArray) unreadable.push({ index: -1, value, reason: 'the entries are not a list' });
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
    return { ok: false, declined: true, reason: 'the file is not JSON', code: 'not-json' };
  }
  if (!isRecord(value)) return { ok: false, declined: true, reason: 'the file is not a Caotang sources file', code: 'foreign' };
  if (value['version'] === 1 && !('sources' in value) && !('annotations' in value)) {
    return { ok: false, declined: true, reason: 'the file is not a Caotang sources file', code: 'foreign', formatVersion: value['version'] };
  }
  if (value['version'] !== 1) {
    const newer = typeof value['version'] === 'number' && value['version'] > 1;
    return {
      ok: false,
      declined: true,
      reason: 'the file is not a Caotang version-1 sources file',
      code: newer ? 'newer-format' : 'foreign',
      formatVersion: value['version'],
    };
  }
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
    serialize: () => `${JSON.stringify(value, null, 2)}\n`,
  };
}

export function emptySourcesFile(): { version: 1; sources: Source[]; annotations: SourceAnnotation[] } {
  return { version: 1, sources: [], annotations: [] };
}
