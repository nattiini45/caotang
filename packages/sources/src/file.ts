/** Unknown-tolerant `sources.json` reading — sources-and-evidence.md §2.2. */

import { isFiniteNumber, isRecord, isString, listOf, matching, oneOf, optional, shape, stringList, wholeFrom } from './checks.js';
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
const ANNOTATION_KINDS = new Set(['highlight', 'citation']);
const ANNOTATION_ORIGINS = new Set(['writer', 'agent']);

const optionalString = optional(isString);
const optionalCount = optional(wholeFrom(0));

function validAddress(value: unknown): value is SourceAddress {
  if (!isRecord(value)) return false;
  if ('page' in value) return wholeFrom(0)(value['page']);
  return typeof value['block'] === 'string' && value['block'] !== '';
}

const validTextInfo = shape({
  extractor: isString,
  sha256: isString,
  extractedAt: isString,
  pages: optionalCount,
  blocks: optionalCount,
  artifact: optionalString,
});

const validRect = shape({ x: isFiniteNumber, y: isFiniteNumber, w: isFiniteNumber, h: isFiniteNumber });

const anchorFields = shape<SourceAnchor>({
  address: validAddress,
  from: wholeFrom(0),
  to: wholeFrom(0),
  exact: isString,
  prefix: isString,
  suffix: isString,
  sourceSha: isString,
  textSha: isString,
  rects: optional(listOf(validRect)),
});

/** An anchor's range runs forwards: `to` is never before `from`. */
function validAnchor(value: unknown): value is SourceAnchor {
  return anchorFields(value) && value.to >= value.from;
}

const validSource = shape<Source>({
  id: matching(SOURCE_ID_PATTERN),
  kind: oneOf(SOURCE_KINDS),
  title: isString,
  origin: shape({ importedAt: isString, via: oneOf(ORIGIN_VIAS), url: optionalString, fileName: optionalString }),
  addedAt: isString,
  updatedAt: isString,
  file: optionalString,
  sha256: optionalString,
  limitation: optionalString,
  bibliographyKey: optionalString,
  text: optional(validTextInfo),
  bytes: optional((value) => isFiniteNumber(value) && value >= 0),
  year: optional(wholeFrom(Number.NEGATIVE_INFINITY)),
  authors: optional(stringList),
  tags: optional(stringList),
});

const validAnnotation = shape<SourceAnnotation>({
  id: matching(ANNOTATION_ID_PATTERN),
  sourceId: matching(SOURCE_ID_PATTERN),
  kind: oneOf(ANNOTATION_KINDS),
  anchor: validAnchor,
  origin: oneOf(ANNOTATION_ORIGINS),
  note: optionalString,
  tags: optional(stringList),
  createdAt: isString,
  updatedAt: isString,
});

function readEntries<T>(value: unknown, valid: (entry: unknown) => entry is T): { entries: T[]; unreadable: UnreadableEntry[] } {
  const entries: T[] = [];
  const unreadable: UnreadableEntry[] = [];
  if (value !== undefined && !Array.isArray(value)) unreadable.push({ index: -1, value, reason: 'the entries are not a list' });
  (Array.isArray(value) ? value : []).forEach((entry, index) => {
    if (valid(entry)) entries.push(entry);
    else unreadable.push({ index, value: entry, reason: 'the entry is not one this build can read' });
  });
  return { entries, unreadable };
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
