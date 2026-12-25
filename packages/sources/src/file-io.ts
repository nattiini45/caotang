/**
 * `sources.json` and the flat `sources/` artifact folder — sources-and-evidence.md §2.2.
 *
 * The port is structural so this package stays independent of the store: the store's
 * `ArtifactFs` satisfies it, and tests can use a small memory binding. Every mutation is
 * atomic through the port; recovery keeps an unreadable live file beside the backups it
 * cannot replace.
 */

import { isFiniteNumber, isRecord, isString, listOf, optional, shape, stringList } from './checks.js';
import { emptySourcesFile, parseSourcesFile, type ParseSourcesResult, type UnreadableEntry } from './file.js';
import { SOURCE_ID_PATTERN, SOURCE_LIMITS, type Source, type SourceAnnotation } from './model.js';
import type { ReadingProjection } from './projection.js';

export const SOURCES_FILE = 'sources.json';
export const SOURCES_DIRECTORY = 'sources';
export const SOURCES_SNAPSHOT_COUNT = 3;
export const SOURCES_PROJECTION_SUFFIX = '.text.json';

const shelfDecoder = new TextDecoder('utf-8', { fatal: true });

/** A shelf that read: the result a save preserves unknown data through. */
type ParsedShelf = Extract<ParseSourcesResult, { ok: true }>;

type ShelfReadResult = ParseSourcesResult | { readonly ok: false; readonly declined: true; readonly reason: string; readonly code: 'not-text' };

function shelfText(bytes: Uint8Array): string | undefined {
  try {
    return shelfDecoder.decode(bytes);
  } catch {
    return undefined;
  }
}

export interface SourcesArtifactFs {
  read(path: string): Promise<string>;
  writeAtomic(path: string, contents: string): Promise<void>;
  listFiles(dir: string): Promise<string[]>;
  listDirs(dir: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  ensureDir(dir: string): Promise<void>;
  remove(path: string): Promise<void>;
  readBytes(path: string): Promise<Uint8Array>;
  writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void>;
}

export class SourceStorageError extends Error {
  constructor(readonly code: 'read-only' | 'unpreservable' | 'cap' | 'invalid-artifact', message: string) {
    super(message);
    this.name = 'SourceStorageError';
  }
}

export interface SourcesFileData {
  version: 1;
  sources: Source[];
  annotations: SourceAnnotation[];
}

export interface SourcesLoadNotice {
  readonly code: string;
  readonly message: string;
}

export type SourcesLoadStatus = 'absent' | 'loaded' | 'recovered' | 'read-only';

export interface LoadSourcesResult {
  readonly status: SourcesLoadStatus;
  readonly file: SourcesFileData;
  readonly notices: readonly SourcesLoadNotice[];
  readonly writable: boolean;
  readonly preservedAs?: string;
  /** The parse result a save preserves unknown data through. Internal to the storage round trip. */
  readonly parsed?: ParsedShelf;
}

/** Whether two shelf metadata values name the same sources and annotations. Byte preservation uses it to leave an untouched shelf file alone. */
export function sameSourcesFileData(a: SourcesFileData, b: SourcesFileData): boolean {
  return JSON.stringify([a.sources, a.annotations]) === JSON.stringify([b.sources, b.annotations]);
}

export interface LoadSourcesOptions {
  readonly now?: Date;
  readonly readOnly?: boolean;
}

function mutableFile(parsed: ParsedShelf): SourcesFileData {
  return { version: 1, sources: [...parsed.sources], annotations: [...parsed.annotations] };
}

function corruptSourcesFile(when: Date): string {
  return `${SOURCES_FILE}.corrupt-${when.toISOString().replace(/[:.]/g, '-')}`;
}

function sourcesSnapshotFile(n: number): string {
  return `${SOURCES_FILE}.bak.${n}`;
}

async function readSnapshot(fs: SourcesArtifactFs, path: string): Promise<ParsedShelf | undefined> {
  if (!(await fs.exists(path))) return undefined;
  try {
    const text = shelfText(await fs.readBytes(path));
    if (text === undefined) return undefined;
    const parsed = parseSourcesFile(text);
    return parsed.ok ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function newestReadableSnapshot(fs: SourcesArtifactFs): Promise<{ path: string; parsed: ParsedShelf } | undefined> {
  for (let n = 1; n <= SOURCES_SNAPSHOT_COUNT; n += 1) {
    const path = sourcesSnapshotFile(n);
    const parsed = await readSnapshot(fs, path);
    if (parsed !== undefined) return { path, parsed };
  }
  return undefined;
}

const LOSS_MESSAGE = 'No earlier version of sources.json could be read. The shelf opens empty, and the kept copy is the only record of what it held.';

const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Why a save refuses a shelf that loaded read-only, by the load notice's code. */
const READ_ONLY_AT_SAVE: Readonly<Record<string, string>> = {
  'foreign-file': 'sources.json is read-only because it is not a Caotang sources file, and it cannot be saved by this one.',
  'newer-format': 'sources.json was written by a newer Caotang and cannot be saved by this one.',
};

/** Why a save refuses a live file that changed under it into one it must not overwrite. */
const REPLACED_WHILE_OPEN: Readonly<Record<'foreign' | 'newer-format', string>> = {
  foreign: 'sources.json is read-only because it was replaced by a file that is not a Caotang sources file while this one was open, and it cannot be saved over.',
  'newer-format': 'sources.json was written by a newer Caotang while this one was open, and it cannot be saved over.',
};

/** The shelf fields whose value is not a list, in shelf order. */
function nonListFields(parsed: ParsedShelf): string[] {
  const fields: string[] = [];
  if (parsed.unreadableSources.some((entry) => entry.index < 0)) fields.push('sources');
  if (parsed.unreadableAnnotations.some((entry) => entry.index < 0)) fields.push('annotations');
  return fields;
}

/** The sentence naming every shelf field that is not a list, singular or plural. */
function nonListFieldsClause(fields: readonly string[]): string {
  return fields.length === 1
    ? `The ${fields[0]} field is not a list.`
    : `The ${fields.join(' and ')} fields are not lists.`;
}

/** Why a loaded shelf with a non-list field cannot be saved; the shared clause is stated once however many fields are named. */
function unpreservableMessage(fields: readonly string[]): string {
  return fields.length === 1
    ? `${nonListFieldsClause(fields)} This build still shows the entries it can read, but it cannot save sources.json without dropping that value, so saving is refused until the field is a list again.`
    : `${nonListFieldsClause(fields)} This build still shows the entries it can read, but it cannot save sources.json without dropping those values, so saving is refused until the fields are lists again.`;
}

/** Why a save refuses a shelf that became unpreservable while this build was open. */
function replacedWhileOpenUnpreservableMessage(fields: readonly string[]): string {
  return fields.length === 1
    ? `sources.json was replaced while this one was open by a shelf whose ${fields[0]} field is not a list. This build cannot save over it without dropping that value, so the save is refused until the field is a list again.`
    : `sources.json was replaced while this one was open by a shelf whose ${fields.join(' and ')} fields are not lists. This build cannot save over it without dropping those values, so the save is refused until the fields are lists again.`;
}

/** One notice per unreadable entry; index -1 is a field that is not a list at all. */
function entryNotices(entries: readonly UnreadableEntry[], field: string, code: string, noun: string): SourcesLoadNotice[] {
  return entries.map((entry) => entry.index < 0
    ? { code: 'unpreservable-field', message: unpreservableMessage([field]) }
    : { code, message: `${noun} entry ${entry.index + 1} is not one this build can read. It is kept unchanged.` });
}

function unreadableNotices(parsed: ParsedShelf): readonly SourcesLoadNotice[] {
  return [
    ...entryNotices(parsed.unreadableSources, 'sources', 'unreadable-source', 'Source'),
    ...entryNotices(parsed.unreadableAnnotations, 'annotations', 'unreadable-annotation', 'Annotation'),
  ];
}

function unpreservable(parsed: ParsedShelf): boolean {
  return [...parsed.unreadableSources, ...parsed.unreadableAnnotations].some((entry) => entry.index < 0);
}

/** Read the shelf without throwing on its content. Port failures still throw: they are not file corruption. */
export async function loadSources(fs: SourcesArtifactFs, options: LoadSourcesOptions = {}): Promise<LoadSourcesResult> {
  if (!(await fs.exists(SOURCES_FILE))) {
    return { status: 'absent', file: emptySourcesFile(), notices: [], writable: true };
  }
  const bytes = await fs.readBytes(SOURCES_FILE);
  const text = shelfText(bytes);
  const parsed: ShelfReadResult = text === undefined
    ? { ok: false, declined: true, reason: 'the file is not UTF-8 text', code: 'not-text' }
    : parseSourcesFile(text);
  if (parsed.ok) {
    return { status: 'loaded', file: mutableFile(parsed), parsed, notices: unreadableNotices(parsed), writable: !unpreservable(parsed) };
  }
  if (parsed.code === 'foreign' || parsed.code === 'newer-format') {
    const notice: SourcesLoadNotice = parsed.code === 'foreign'
      ? { code: 'foreign-file', message: 'sources.json is valid JSON, but it is not a Caotang sources file. It is not shown and it is not changed.' }
      : { code: 'newer-format', message: `sources.json was written by a newer Caotang (format ${String(parsed.formatVersion)}). The shelf is not shown and the file is not changed.` };
    return { status: 'read-only', file: emptySourcesFile(), notices: [notice], writable: false };
  }

  // A read-only load writes nothing. Otherwise the unreadable file is kept under its corrupt name, and the newest readable snapshot,
  // or an empty shelf when none reads, replaces it.
  const preservedAs = options.readOnly === true ? undefined : corruptSourcesFile(options.now ?? new Date());
  if (preservedAs !== undefined) await fs.writeBytesAtomic(preservedAs, bytes);
  const failure = `sources.json could not be read (${parsed.reason}). ${preservedAs === undefined ? 'It is not changed' : `The unreadable file is kept as ${preservedAs}`}`;
  const snapshot = await newestReadableSnapshot(fs);
  const kept = preservedAs === undefined ? {} : { preservedAs };
  if (snapshot === undefined) {
    const empty = emptySourcesFile();
    if (preservedAs !== undefined) await fs.writeAtomic(SOURCES_FILE, jsonText(empty));
    return { status: 'recovered', file: empty, notices: [{ code: 'corrupt-file', message: `${failure}. ${LOSS_MESSAGE}` }], writable: true, ...kept };
  }
  if (preservedAs !== undefined) await fs.writeAtomic(SOURCES_FILE, jsonText(snapshot.parsed.root));
  return {
    status: 'recovered',
    file: mutableFile(snapshot.parsed),
    parsed: snapshot.parsed,
    notices: [{ code: 'restored-from-snapshot', message: `${failure}, and ${snapshot.path} is used instead.` }, ...unreadableNotices(snapshot.parsed)],
    writable: !unpreservable(snapshot.parsed),
    ...kept,
  };
}

function mergeEntries<T extends { readonly id: string }>(original: unknown, next: readonly T[], unreadableIndexes: ReadonlySet<number>): unknown[] {
  if (!Array.isArray(original)) return [...next];
  const queues = new Map<string, T[]>();
  for (const entry of next) {
    const queue = queues.get(entry.id) ?? [];
    queue.push(entry);
    queues.set(entry.id, queue);
  }
  const merged: unknown[] = [];
  original.forEach((entry, index) => {
    if (unreadableIndexes.has(index)) {
      merged.push(entry);
      return;
    }
    if (!isRecord(entry) || typeof entry['id'] !== 'string') return;
    const queue = queues.get(entry['id']);
    const replacement = queue?.shift();
    if (replacement !== undefined) merged.push(replacement);
  });
  for (const queue of queues.values()) merged.push(...queue);
  return merged;
}

function serializeSourcesData(load: LoadSourcesResult, file: SourcesFileData): string {
  const parsed = load.parsed;
  if (parsed === undefined) return jsonText(file);
  if (unpreservable(parsed)) {
    throw new SourceStorageError('unpreservable', 'sources.json has a shelf field that is not a list, so this build cannot save it without dropping the unreadable value.');
  }
  const root: Record<string, unknown> = { ...parsed.root };
  root['version'] = 1;
  root['sources'] = mergeEntries(parsed.root['sources'], file.sources, new Set(parsed.unreadableSources.map((entry) => entry.index)));
  root['annotations'] = mergeEntries(parsed.root['annotations'], file.annotations, new Set(parsed.unreadableAnnotations.map((entry) => entry.index)));
  return jsonText(root);
}

async function rotateSources(fs: SourcesArtifactFs, next: string, now: Date): Promise<void> {
  if (!(await fs.exists(SOURCES_FILE))) return;
  const currentBytes = await fs.readBytes(SOURCES_FILE);
  const current = shelfText(currentBytes);
  if (current === next) return;
  if (current === undefined) {
    await fs.writeBytesAtomic(corruptSourcesFile(now), currentBytes);
    return;
  }
  const parsed = parseSourcesFile(current);
  if (!parsed.ok) {
    if (parsed.code === 'not-json') return fs.writeBytesAtomic(corruptSourcesFile(now), currentBytes);
    throw new SourceStorageError('read-only', REPLACED_WHILE_OPEN[parsed.code]);
  }
  if (unpreservable(parsed)) throw new SourceStorageError('unpreservable', replacedWhileOpenUnpreservableMessage(nonListFields(parsed)));
  const oldest = sourcesSnapshotFile(SOURCES_SNAPSHOT_COUNT);
  if (await fs.exists(oldest)) await fs.remove(oldest);
  for (let n = SOURCES_SNAPSHOT_COUNT - 1; n >= 1; n -= 1) {
    const from = sourcesSnapshotFile(n);
    if (!(await fs.exists(from))) continue;
    await fs.writeAtomic(sourcesSnapshotFile(n + 1), await fs.read(from));
  }
  await fs.writeAtomic(sourcesSnapshotFile(1), current);
}

/** Write the shelf atomically after rotating its previous readable generation. */
export async function saveSources(fs: SourcesArtifactFs, load: LoadSourcesResult, file: SourcesFileData, options: { now?: Date } = {}): Promise<void> {
  if (!load.writable) {
    const codes = new Set(load.notices.map((notice) => notice.code));
    // The table's order is the precedence: a foreign file's sentence wins over a newer format's.
    const readOnly = Object.keys(READ_ONLY_AT_SAVE).find((code) => codes.has(code));
    if (codes.has('unpreservable-field')) {
      const fields = load.parsed === undefined ? [] : nonListFields(load.parsed);
      const message = readOnly !== undefined
        ? READ_ONLY_AT_SAVE[readOnly]!
        : fields.length === 0
          ? 'sources.json has a shelf field that is not a list, so this build cannot save it without dropping the unreadable value.'
          : unpreservableMessage(fields);
      throw new SourceStorageError('unpreservable', message);
    }
    // A notice code this build does not know still gets a sentence, never an empty message.
    const message = readOnly === undefined
      ? 'sources.json is read-only in this load, and it cannot be saved by this one.'
      : READ_ONLY_AT_SAVE[readOnly]!;
    throw new SourceStorageError('read-only', message);
  }
  const text = serializeSourcesData(load, file);
  await rotateSources(fs, text, options.now ?? new Date());
  await fs.writeAtomic(SOURCES_FILE, text);
}

const EXTENSION = /^[a-z0-9]{1,12}$/;

function checkedSourceId(id: string): void {
  if (!SOURCE_ID_PATTERN.test(id)) throw new SourceStorageError('invalid-artifact', 'a source artifact name must use its opaque source id');
}

export function sourceBytesPath(id: string, extension: string): string {
  checkedSourceId(id);
  if (!EXTENSION.test(extension)) throw new SourceStorageError('invalid-artifact', 'a source extension must be a short lowercase file extension');
  return `${SOURCES_DIRECTORY}/${id}.${extension}`;
}

export function sourceProjectionPath(id: string): string {
  checkedSourceId(id);
  return `${SOURCES_DIRECTORY}/${id}${SOURCES_PROJECTION_SUFFIX}`;
}

/** The content-named artifact a re-extraction writes (§5.4): immutable, so undo never needs its bytes back. */
export function sourceRetextProjectionPath(id: string, sha256: string): string {
  checkedSourceId(id);
  if (!/^[0-9a-f]{64}$/u.test(sha256)) throw new SourceStorageError('invalid-artifact', 'a re-extraction artifact name carries the projection hash');
  return `${SOURCES_DIRECTORY}/${id}.text.${sha256}.json`;
}

/** The artifact a record's current projection lives in: the explicit field, or the first extraction's canonical path. */
export function sourceProjectionArtifactPath(source: { readonly id: string; readonly text?: { readonly artifact?: string } | undefined }): string {
  return source.text?.artifact ?? sourceProjectionPath(source.id);
}

export async function writeSourceBytes(fs: SourcesArtifactFs, id: string, extension: string, bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > SOURCE_LIMITS.originalBytes) throw new SourceStorageError('cap', 'This file is larger than 32 MB, which is the limit for one source.');
  const path = sourceBytesPath(id, extension);
  await fs.ensureDir(SOURCES_DIRECTORY);
  await fs.writeBytesAtomic(path, bytes);
  return path;
}

export async function readSourceBytes(fs: SourcesArtifactFs, id: string, extension: string): Promise<Uint8Array> {
  return fs.readBytes(sourceBytesPath(id, extension));
}

/** The untrusted-bytes shape check a projection artifact passes before anything reads it (§2.2: project files are untrusted input). */
export const validProjection = shape<ReadingProjection>({
  version: (value) => value === 1,
  extractor: isString,
  pages: optional(listOf(shape({ width: isFiniteNumber, height: isFiniteNumber, lines: stringList }))),
  blocks: optional(listOf(shape({ id: isString, heading: optional((value) => typeof value === 'number'), lines: stringList }))),
});

/** The canonical projection artifact text, capped before a caller writes it. */
export function serializeReadingProjection(projection: ReadingProjection): string {
  const text = jsonText(projection);
  if (new TextEncoder().encode(text).byteLength > SOURCE_LIMITS.projectionBytes) throw new SourceStorageError('cap', 'The text of this source is larger than the 16 MB a source may carry.');
  return text;
}

export async function writeReadingProjection(fs: SourcesArtifactFs, id: string, projection: ReadingProjection): Promise<string> {
  const path = sourceProjectionPath(id);
  await fs.ensureDir(SOURCES_DIRECTORY);
  await fs.writeAtomic(path, serializeReadingProjection(projection));
  return path;
}

export async function readReadingProjection(fs: SourcesArtifactFs, id: string): Promise<ReadingProjection> {
  const text = await fs.read(sourceProjectionPath(id));
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SourceStorageError('invalid-artifact', 'the reading projection is not JSON');
  }
  if (!validProjection(value)) throw new SourceStorageError('invalid-artifact', 'the reading projection is not one this build can read');
  return value;
}
