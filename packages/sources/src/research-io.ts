/**
 * `research.json` reading and writing — sources-and-evidence.md §2.2, §6.1.
 *
 * The same rules as `sources.json` (`file-io.ts`): unknown fields and unreadable entries travel through a
 * save unchanged, a foreign or newer file is read-only, a damaged file is kept under its corrupt name and the
 * newest readable snapshot replaces it, and every save rotates three numbered snapshots first.
 */

import { isRecord } from './checks.js';
import { emptyResearchFile, parseResearchFile, type ParseResearchResult, type UnreadableRecord } from './research.js';
import type { ResearchRecord } from './research.js';
import { SourceStorageError, type SourcesArtifactFs } from './file-io.js';

export const RESEARCH_FILE = 'research.json';
export const RESEARCH_SNAPSHOT_COUNT = 3;
export type ResearchArtifactFs = SourcesArtifactFs;

export interface ResearchFileData {
  version: 1;
  records: ResearchRecord[];
}

export interface ResearchLoadNotice {
  readonly code: string;
  readonly message: string;
}

export type ResearchLoadStatus = 'absent' | 'loaded' | 'recovered' | 'read-only';

export interface LoadResearchResult {
  readonly status: ResearchLoadStatus;
  readonly file: ResearchFileData;
  readonly notices: readonly ResearchLoadNotice[];
  readonly writable: boolean;
  readonly preservedAs?: string;
  /** The parse result a save preserves unknown data through. Internal to the storage round trip. */
  readonly parsed?: ParsedResearch;
}

type ParsedResearch = Extract<ParseResearchResult, { ok: true }>;
type ResearchReadResult = ParseResearchResult | { readonly ok: false; readonly declined: true; readonly reason: string; readonly code: 'not-text' };

const decoder = new TextDecoder('utf-8', { fatal: true });
const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Whether two research record values hold the same records. Byte preservation uses it to leave an untouched file alone. */
export function sameResearchFileData(a: ResearchFileData, b: ResearchFileData): boolean {
  return JSON.stringify(a.records) === JSON.stringify(b.records);
}

function researchText(bytes: Uint8Array): string | undefined {
  try {
    return decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

function mutableFile(parsed: ParsedResearch): ResearchFileData {
  return { version: 1, records: [...parsed.records] };
}

function corruptFile(when: Date): string {
  return `${RESEARCH_FILE}.corrupt-${when.toISOString().replace(/[:.]/g, '-')}`;
}

function snapshotFile(n: number): string {
  return `${RESEARCH_FILE}.bak.${n}`;
}

async function readSnapshot(fs: ResearchArtifactFs, path: string): Promise<ParsedResearch | undefined> {
  if (!(await fs.exists(path))) return undefined;
  // A read failure is storage trouble, not unreadable content: it propagates so recovery never mistakes it for an older or
  // empty snapshot and replaces the live file. Successfully read bytes that fail decoding or parsing are still skipped.
  const text = researchText(await fs.readBytes(path));
  if (text === undefined) return undefined;
  const parsed = parseResearchFile(text);
  return parsed.ok ? parsed : undefined;
}

async function newestReadableSnapshot(fs: ResearchArtifactFs): Promise<{ path: string; parsed: ParsedResearch } | undefined> {
  for (let n = 1; n <= RESEARCH_SNAPSHOT_COUNT; n += 1) {
    const path = snapshotFile(n);
    const parsed = await readSnapshot(fs, path);
    if (parsed !== undefined) return { path, parsed };
  }
  return undefined;
}

const LOSS_MESSAGE = 'No earlier version of research.json could be read. The research record opens empty, and the kept copy is the only record of what it held.';

const READ_ONLY_AT_SAVE: Readonly<Record<string, string>> = {
  'foreign-file': 'research.json is read-only because it is not a Caotang research file, and it cannot be saved by this one.',
  'newer-format': 'research.json was written by a newer Caotang and cannot be saved by this one.',
};

const REPLACED_WHILE_OPEN: Readonly<Record<'foreign' | 'newer-format', string>> = {
  foreign: 'research.json is read-only because it was replaced by a file that is not a Caotang research file while this one was open, and it cannot be saved over.',
  'newer-format': 'research.json was written by a newer Caotang while this one was open, and it cannot be saved over.',
};

function entryNotices(entries: readonly UnreadableRecord[]): ResearchLoadNotice[] {
  return entries.map((entry) => entry.index < 0
    ? { code: 'unpreservable-field', message: 'The records field is not a list. This build still shows the entries it can read, but it cannot save research.json without dropping that value, so saving is refused until the field is a list again.' }
    : { code: 'unreadable-record', message: `Record entry ${entry.index + 1} ${entry.reason}. It is not shown, and it is kept unchanged.` });
}

function unreadableNotices(parsed: ParsedResearch): readonly ResearchLoadNotice[] {
  return entryNotices(parsed.unreadableRecords);
}

function unpreservable(parsed: ParsedResearch): boolean {
  return parsed.unreadableRecords.some((entry) => entry.index < 0);
}

function unpreservableMessage(notices: readonly ResearchLoadNotice[]): string {
  return notices.filter((notice) => notice.code === 'unpreservable-field').map((notice) => notice.message).join(' ');
}

export interface LoadResearchOptions {
  readonly now?: Date;
  readonly readOnly?: boolean;
}

/** Read the research record without throwing on its content. Port failures still throw: they are not file corruption. */
export async function loadResearch(fs: ResearchArtifactFs, options: LoadResearchOptions = {}): Promise<LoadResearchResult> {
  if (!(await fs.exists(RESEARCH_FILE))) {
    return { status: 'absent', file: emptyResearchFile(), notices: [], writable: true };
  }
  const bytes = await fs.readBytes(RESEARCH_FILE);
  const text = researchText(bytes);
  const parsed: ResearchReadResult = text === undefined
    ? { ok: false, declined: true, reason: 'the file is not UTF-8 text', code: 'not-text' }
    : parseResearchFile(text);
  if (parsed.ok) {
    return { status: 'loaded', file: mutableFile(parsed), parsed, notices: unreadableNotices(parsed), writable: !unpreservable(parsed) };
  }
  if (parsed.code === 'foreign' || parsed.code === 'newer-format') {
    const notice: ResearchLoadNotice = parsed.code === 'foreign'
      ? { code: 'foreign-file', message: 'research.json is valid JSON, but it is not a Caotang research file. It is not shown and it is not changed.' }
      : { code: 'newer-format', message: `research.json was written by a newer Caotang (format ${String(parsed.formatVersion)}). The research record is not shown and the file is not changed.` };
    return { status: 'read-only', file: emptyResearchFile(), notices: [notice], writable: false };
  }

  const preservedAs = options.readOnly === true ? undefined : corruptFile(options.now ?? new Date());
  if (preservedAs !== undefined) await fs.writeBytesAtomic(preservedAs, bytes);
  const failure = `research.json could not be read (${parsed.reason}). ${preservedAs === undefined ? 'It is not changed' : `The unreadable file is kept as ${preservedAs}`}`;
  const snapshot = await newestReadableSnapshot(fs);
  const kept = preservedAs === undefined ? {} : { preservedAs };
  if (snapshot === undefined) {
    const empty = emptyResearchFile();
    if (preservedAs !== undefined) await fs.writeAtomic(RESEARCH_FILE, jsonText(empty));
    return { status: 'recovered', file: empty, notices: [{ code: 'corrupt-file', message: `${failure}. ${LOSS_MESSAGE}` }], writable: true, ...kept };
  }
  if (preservedAs !== undefined) await fs.writeAtomic(RESEARCH_FILE, jsonText(snapshot.parsed.root));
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

function serializeResearchData(load: LoadResearchResult, file: ResearchFileData): string {
  const parsed = load.parsed;
  if (parsed === undefined) return jsonText(file);
  if (unpreservable(parsed)) {
    throw new SourceStorageError('unpreservable', 'research.json has a records field that is not a list, so this build cannot save it without dropping the unreadable value.');
  }
  const root: Record<string, unknown> = { ...parsed.root };
  root['version'] = 1;
  root['records'] = mergeEntries(parsed.root['records'], file.records, new Set(parsed.unreadableRecords.map((entry) => entry.index)));
  return jsonText(root);
}

async function rotateResearch(fs: ResearchArtifactFs, next: string, now: Date): Promise<void> {
  if (!(await fs.exists(RESEARCH_FILE))) return;
  const currentBytes = await fs.readBytes(RESEARCH_FILE);
  const current = researchText(currentBytes);
  if (current === next) return;
  if (current === undefined) {
    await fs.writeBytesAtomic(corruptFile(now), currentBytes);
    return;
  }
  const parsed = parseResearchFile(current);
  if (!parsed.ok) {
    if (parsed.code === 'not-json') return fs.writeBytesAtomic(corruptFile(now), currentBytes);
    throw new SourceStorageError('read-only', REPLACED_WHILE_OPEN[parsed.code]);
  }
  if (unpreservable(parsed)) throw new SourceStorageError('unpreservable', unpreservableMessage(unreadableNotices(parsed)));
  const oldest = snapshotFile(RESEARCH_SNAPSHOT_COUNT);
  if (await fs.exists(oldest)) await fs.remove(oldest);
  for (let n = RESEARCH_SNAPSHOT_COUNT - 1; n >= 1; n -= 1) {
    const from = snapshotFile(n);
    if (!(await fs.exists(from))) continue;
    await fs.writeAtomic(snapshotFile(n + 1), await fs.read(from));
  }
  await fs.writeAtomic(snapshotFile(1), current);
}

/** Write the research record atomically after rotating its previous readable generation. */
export async function saveResearch(fs: ResearchArtifactFs, load: LoadResearchResult, file: ResearchFileData, options: { now?: Date } = {}): Promise<void> {
  if (!load.writable) {
    const codes = new Set(load.notices.map((notice) => notice.code));
    const readOnly = Object.keys(READ_ONLY_AT_SAVE).find((code) => codes.has(code));
    const message = readOnly === undefined ? unpreservableMessage(load.notices) : READ_ONLY_AT_SAVE[readOnly]!;
    throw new SourceStorageError(codes.has('unpreservable-field') ? 'unpreservable' : 'read-only', message);
  }
  const text = serializeResearchData(load, file);
  await rotateResearch(fs, text, options.now ?? new Date());
  await fs.writeAtomic(RESEARCH_FILE, text);
}
