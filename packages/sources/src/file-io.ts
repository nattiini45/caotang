/**
 * `sources.json` and the flat `sources/` artifact folder — sources-and-evidence.md §2.2.
 *
 * The port is structural so this package stays independent of the store: the store's
 * `ArtifactFs` satisfies it, and tests can use a small memory binding. Every mutation is
 * atomic through the port; recovery keeps an unreadable live file beside the backups it
 * cannot replace.
 */

import { emptySourcesFile, parseSourcesFile, type ParseSourcesResult } from './file.js';
import type { Source, SourceAnnotation } from './model.js';
import type { ReadingProjection } from './projection.js';

export const SOURCES_FILE = 'sources.json';
export const SOURCES_DIRECTORY = 'sources';
export const SOURCES_SNAPSHOT_COUNT = 3;
export const SOURCES_PROJECTION_SUFFIX = '.text.json';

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
  readonly parsed?: Extract<ParseSourcesResult, { ok: true }>;
}

export interface LoadSourcesOptions {
  readonly now?: Date;
  readonly readOnly?: boolean;
}

function mutableFile(parsed: Extract<ParseSourcesResult, { ok: true }>): SourcesFileData {
  return { version: 1, sources: [...parsed.sources], annotations: [...parsed.annotations] };
}

function corruptSourcesFile(when: Date): string {
  return `${SOURCES_FILE}.corrupt-${when.toISOString().replace(/[:.]/g, '-')}`;
}

function sourcesSnapshotFile(n: number): string {
  return `${SOURCES_FILE}.bak.${n}`;
}

async function readSnapshot(fs: SourcesArtifactFs, path: string): Promise<Extract<ParseSourcesResult, { ok: true }> | undefined> {
  if (!(await fs.exists(path))) return undefined;
  try {
    const parsed = parseSourcesFile(await fs.read(path));
    return parsed.ok ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function newestReadableSnapshot(fs: SourcesArtifactFs): Promise<{ path: string; parsed: Extract<ParseSourcesResult, { ok: true }> } | undefined> {
  for (let n = 1; n <= SOURCES_SNAPSHOT_COUNT; n += 1) {
    const path = sourcesSnapshotFile(n);
    const parsed = await readSnapshot(fs, path);
    if (parsed !== undefined) return { path, parsed };
  }
  return undefined;
}

const LOSS_MESSAGE = 'No earlier version of sources.json could be read. The shelf opens empty, and the kept copy is the only record of what it held.';

function unreadableNotices(parsed: Extract<ParseSourcesResult, { ok: true }>): readonly SourcesLoadNotice[] {
  return [
    ...parsed.unreadableSources.map((entry) => ({ code: 'unreadable-source', message: `Source entry ${entry.index + 1} is not one this build can read. It is kept unchanged.` })),
    ...parsed.unreadableAnnotations.map((entry) => ({ code: 'unreadable-annotation', message: `Annotation entry ${entry.index + 1} is not one this build can read. It is kept unchanged.` })),
  ];
}

async function recoveredWithoutWrites(fs: SourcesArtifactFs, reason: string): Promise<LoadSourcesResult> {
  const snapshot = await newestReadableSnapshot(fs);
  if (snapshot !== undefined) {
    return {
      status: 'recovered',
      file: mutableFile(snapshot.parsed),
      parsed: snapshot.parsed,
      notices: [{ code: 'restored-from-snapshot', message: `sources.json could not be read (${reason}). It is not changed, and ${snapshot.path} is used instead.` }],
      writable: true,
    };
  }
  return {
    status: 'recovered',
    file: emptySourcesFile(),
    notices: [{ code: 'corrupt-file', message: `sources.json could not be read (${reason}). It is not changed. ${LOSS_MESSAGE}` }],
    writable: true,
  };
}

/** Read the shelf without throwing on its content. Port failures still throw: they are not file corruption. */
export async function loadSources(fs: SourcesArtifactFs, options: LoadSourcesOptions = {}): Promise<LoadSourcesResult> {
  if (!(await fs.exists(SOURCES_FILE))) {
    return { status: 'absent', file: emptySourcesFile(), notices: [], writable: true };
  }
  const text = await fs.read(SOURCES_FILE);
  const parsed = parseSourcesFile(text);
  if (parsed.ok) {
    return { status: 'loaded', file: mutableFile(parsed), parsed, notices: unreadableNotices(parsed), writable: true };
  }
  if (parsed.code === 'newer-format') {
    return {
      status: 'read-only',
      file: emptySourcesFile(),
      notices: [{ code: 'newer-format', message: `sources.json was written by a newer Caotang (format ${String(parsed.formatVersion)}). The shelf is not shown and the file is not changed.` }],
      writable: false,
    };
  }
  if (options.readOnly === true) return recoveredWithoutWrites(fs, parsed.reason);

  const preservedAs = corruptSourcesFile(options.now ?? new Date());
  await fs.writeAtomic(preservedAs, text);
  const snapshot = await newestReadableSnapshot(fs);
  if (snapshot !== undefined) {
    const restored = serializeParsedSources(snapshot.parsed);
    await fs.writeAtomic(SOURCES_FILE, restored);
    return {
      status: 'recovered',
      file: mutableFile(snapshot.parsed),
      parsed: snapshot.parsed,
      notices: [{ code: 'restored-from-snapshot', message: `sources.json could not be read (${parsed.reason}). The unreadable file is kept as ${preservedAs}, and ${snapshot.path} is used instead.` }],
      writable: true,
      preservedAs,
    };
  }
  const empty = emptySourcesFile();
  await fs.writeAtomic(SOURCES_FILE, `${JSON.stringify(empty, null, 2)}\n`);
  return {
    status: 'recovered',
    file: empty,
    notices: [{ code: 'corrupt-file', message: `sources.json could not be read (${parsed.reason}). The unreadable file is kept as ${preservedAs}. ${LOSS_MESSAGE}` }],
    writable: true,
    preservedAs,
  };
}

function serializeParsedSources(parsed: Extract<ParseSourcesResult, { ok: true }>): string {
  return `${JSON.stringify(parsed.root, null, 2)}\n`;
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
    if (typeof entry !== 'object' || entry === null || !('id' in entry) || typeof entry.id !== 'string') return;
    const queue = queues.get(entry.id);
    const replacement = queue?.shift();
    if (replacement !== undefined) merged.push(replacement);
  });
  for (const queue of queues.values()) merged.push(...queue);
  return merged;
}

function serializeSourcesData(load: LoadSourcesResult, file: SourcesFileData): string {
  const parsed = load.parsed;
  if (parsed === undefined) return `${JSON.stringify(file, null, 2)}\n`;
  if (parsed.unreadableSources.some((entry) => entry.index < 0) || parsed.unreadableAnnotations.some((entry) => entry.index < 0)) {
    throw new SourceStorageError('unpreservable', 'sources.json has a shelf field that is not a list, so this build cannot save it without dropping the unreadable value.');
  }
  const root: Record<string, unknown> = { ...parsed.root };
  root['version'] = 1;
  root['sources'] = mergeEntries(parsed.root['sources'], file.sources, new Set(parsed.unreadableSources.map((entry) => entry.index)));
  root['annotations'] = mergeEntries(parsed.root['annotations'], file.annotations, new Set(parsed.unreadableAnnotations.map((entry) => entry.index)));
  return `${JSON.stringify(root, null, 2)}\n`;
}

async function rotateSources(fs: SourcesArtifactFs, next: string, now: Date): Promise<void> {
  if (!(await fs.exists(SOURCES_FILE))) return;
  const current = await fs.read(SOURCES_FILE);
  if (current === next) return;
  const parsed = parseSourcesFile(current);
  if (!parsed.ok && parsed.code === 'newer-format') {
    throw new SourceStorageError('read-only', 'sources.json was written by a newer Caotang while this one was open, and it cannot be saved over.');
  }
  if (!parsed.ok) {
    await fs.writeAtomic(corruptSourcesFile(now), current);
    return;
  }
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
  if (!load.writable) throw new SourceStorageError('read-only', 'sources.json was written by a newer Caotang and cannot be saved by this one.');
  const text = serializeSourcesData(load, file);
  await rotateSources(fs, text, options.now ?? new Date());
  await fs.writeAtomic(SOURCES_FILE, text);
}

const SOURCE_ID = /^s_[0-9A-HJKMNP-TV-Z]{10}$/;
const EXTENSION = /^[a-z0-9]{1,12}$/;

function checkedSourceId(id: string): void {
  if (!SOURCE_ID.test(id)) throw new SourceStorageError('invalid-artifact', 'a source artifact name must use its opaque source id');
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

export async function writeSourceBytes(fs: SourcesArtifactFs, id: string, extension: string, bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > 32 * 1024 * 1024) throw new SourceStorageError('cap', 'This file is larger than 32 MB, which is the limit for one source.');
  const path = sourceBytesPath(id, extension);
  await fs.ensureDir(SOURCES_DIRECTORY);
  await fs.writeBytesAtomic(path, bytes);
  return path;
}

export async function readSourceBytes(fs: SourcesArtifactFs, id: string, extension: string): Promise<Uint8Array> {
  return fs.readBytes(sourceBytesPath(id, extension));
}

function stringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((line) => typeof line === 'string');
}

function validProjection(value: unknown): value is ReadingProjection {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const pagesValid = record['pages'] === undefined || (Array.isArray(record['pages']) && record['pages'].every((page) => typeof page === 'object'
    && page !== null
    && !Array.isArray(page)
    && typeof (page as Record<string, unknown>)['width'] === 'number'
    && Number.isFinite((page as Record<string, unknown>)['width'])
    && typeof (page as Record<string, unknown>)['height'] === 'number'
    && Number.isFinite((page as Record<string, unknown>)['height'])
    && stringArray((page as Record<string, unknown>)['lines'])));
  const blocksValid = record['blocks'] === undefined || (Array.isArray(record['blocks']) && record['blocks'].every((block) => typeof block === 'object'
    && block !== null
    && !Array.isArray(block)
    && typeof (block as Record<string, unknown>)['id'] === 'string'
    && ((block as Record<string, unknown>)['heading'] === undefined || typeof (block as Record<string, unknown>)['heading'] === 'number')
    && stringArray((block as Record<string, unknown>)['lines'])));
  return record['version'] === 1
    && typeof record['extractor'] === 'string'
    && pagesValid
    && blocksValid;
}

export async function writeReadingProjection(fs: SourcesArtifactFs, id: string, projection: ReadingProjection): Promise<string> {
  const text = `${JSON.stringify(projection, null, 2)}\n`;
  if (new TextEncoder().encode(text).byteLength > 16 * 1024 * 1024) throw new SourceStorageError('cap', 'The text of this source is larger than the 16 MB a source may carry.');
  const path = sourceProjectionPath(id);
  await fs.ensureDir(SOURCES_DIRECTORY);
  await fs.writeAtomic(path, text);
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
