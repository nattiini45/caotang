/**
 * The `sessions.jsonl` appender — [project-format.md §1, §4 and §9 A5](docs/architecture/project-format.md),
 * [editor-engine.md §9](docs/architecture/editor-engine.md) and [command-bus.md §9](docs/architecture/command-bus.md).
 *
 * A5: one JSON line per *session* (`{startedAt, endedAt, wordsWritten, docIds[]}`), not per write. §4: the file is append-only and
 * never rewritten. command-bus §9: appends are a side effect of doc writes, not commands, so the tracker can never fail a
 * `doc.write`. §8: the runtime store holds the log (`appendSession`/`readSessions`) and {@link writeSessionsFile} projects it,
 * leaving every byte the file already holds untouched (docs/decisions.md).
 *
 * Word counts arrive as numbers: editor-engine §9 counts words from the editor's document, which the store does not have, and a
 * Markdown counter here would count front matter and headings into a log kept forever. The tracker owns only the aggregation.
 */

import type { ArtifactFs } from './artifact-fs.js';
import { SESSIONS_FILE } from './paths.js';

/** A5's four fields, in A5's order, which is also the key order on disk. */
export interface SessionRecord {
  /** ISO-8601 instant the session opened. */
  readonly startedAt: string;
  /** ISO-8601 instant it was ended and the line was appended. */
  readonly endedAt: string;
  /** Words written during the session — see {@link SessionWrite}. */
  readonly wordsWritten: number;
  /** Every document written to in the session, first touch first, no repeats. */
  readonly docIds: readonly string[];
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * The A5 shape and nothing stricter: a timestamp need not parse (a future build's instant is still history), but `wordsWritten`
 * must be a whole count, because §2.1 sums it.
 */
export function isSessionRecord(value: unknown): value is SessionRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (!isNonEmptyString(candidate.startedAt)) return false;
  if (!isNonEmptyString(candidate.endedAt)) return false;
  if (!Number.isInteger(candidate.wordsWritten)) return false;
  if ((candidate.wordsWritten as number) < 0) return false;
  if (!Array.isArray(candidate.docIds)) return false;
  return candidate.docIds.every(isNonEmptyString);
}

/** Refuses a record on the write side too: a line no reader accepts would be skipped by every later read of the history. */
export function assertSessionRecord(record: SessionRecord, what: string): void {
  if (isSessionRecord(record)) return;
  throw new Error(`${what}: not a sessions.jsonl record (expected {startedAt, endedAt, wordsWritten, docIds[]})`);
}

/** One line, no newline of its own: the caller decides the separator. */
export function serializeSessionRecord(record: SessionRecord): string {
  assertSessionRecord(record, 'serializeSessionRecord');
  // An explicit literal, so the key order is this function's and not the caller's.
  return JSON.stringify({
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    wordsWritten: record.wordsWritten,
    docIds: [...record.docIds],
  });
}

export interface SerializeSessionsOptions {
  /** Line ending; `\n` by default, so a log written on Windows has the same bytes as one written on Linux. */
  newline?: '\n' | '\r\n';
}

/** The whole `sessions.jsonl` text: one line per record, each line terminated. */
export function serializeSessionsLog(
  records: readonly SessionRecord[],
  options: SerializeSessionsOptions = {},
): string {
  const newline = options.newline ?? '\n';
  return records.map((record) => `${serializeSessionRecord(record)}${newline}`).join('');
}

export interface ParsedSessionsLog {
  /** Every line that was a well-formed A5 record, in file order. */
  readonly records: SessionRecord[];
  /** Lines that were neither blank nor a well-formed record: counted, not thrown, since §4 ranks this file as stats. */
  readonly skipped: number;
}

/** Reads `sessions.jsonl` back. Blank lines are not skips, and both `\n` and `\r\n` separate lines. */
export function parseSessionsLog(text: string): ParsedSessionsLog {
  const records: SessionRecord[] = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      skipped += 1;
      continue;
    }
    if (!isSessionRecord(parsed)) {
      skipped += 1;
      continue;
    }
    records.push(parsed);
  }
  return { records, skipped };
}

/**
 * A write whose history is behind the file's (a cleared store, a second machine): shorter, or — `divergesAt` — of equal length but
 * a different history, which a count cannot see. §4 never rewrites the log, so both are refused.
 */
export class SessionsShrinkError extends Error {
  constructor(
    readonly path: string,
    readonly existingLines: number,
    readonly offeredLines: number,
    /** Index of the first line the file and the export disagree about, or `-1` when the offer is just shorter. */
    readonly divergesAt: number = -1,
  ) {
    // KNOWN GAP: `divergesAt` indexes the parsed records, so each skipped line above it makes the named line one too low. The
    // refusal itself is right; fixing the pointer is a behaviour change. Pinned as-is by sessions.test.ts ("a review").
    super(
      divergesAt === -1
        ? `refusing to write ${path}: it holds ${existingLines} session lines and the export offers ${offeredLines} — writing it would drop history, and §4 says the log is never rewritten`
        : `refusing to write ${path}: its line ${divergesAt + 1} is not the line the export offers — the two histories disagree, so writing would replace recorded history with a different one, and §4 says the log is never rewritten`,
    );
    this.name = 'SessionsShrinkError';
  }
}

/**
 * Compared by A5's four fields, not by bytes: a line with another key order or an extra field would otherwise read as a different
 * history and wedge every export. `docIds` is compared in order, since first-touch order is part of the line.
 */
export function sameSessionLine(a: SessionRecord, b: SessionRecord): boolean {
  return (
    a.startedAt === b.startedAt &&
    a.endedAt === b.endedAt &&
    a.wordsWritten === b.wordsWritten &&
    a.docIds.length === b.docIds.length &&
    a.docIds.every((id, i) => id === b.docIds[i])
  );
}

export interface WriteSessionsOptions extends SerializeSessionsOptions {
  /** Omit to write {@link SESSIONS_FILE} at the project root. */
  path?: string;
}

export interface WriteSessionsReport {
  readonly path: string;
  /** False when the file already held exactly these bytes. */
  readonly written: boolean;
  /** Session lines now in the file; unreadable lines carried forward count in `existingSkipped` instead. */
  readonly lines: number;
  /** Lines the file held before, parsed. */
  readonly existingLines: number;
  /** Unparseable lines already in the file, carried forward verbatim, not repaired. */
  readonly existingSkipped: number;
}

/**
 * Projects the log into the artifact as `sessions.jsonl`, the file's only writer. It never drops a line the file holds (a history
 * behind it, compared line for line, is a {@link SessionsShrinkError}), never rewrites a byte already there (the file's bytes are
 * the head of the next write, so an unreadable line keeps its bytes and position), and never creates an empty file.
 *
 * Preserving rather than refusing an unreadable line is deliberate: a refusal would wedge every export until a human edited the
 * file. The one added byte is a terminator after an unterminated last line, so an appended line is not glued onto it. It is still
 * one atomic `writeAtomic`, never a per-line append (docs/decisions.md: a crash mid-append tears a line).
 */
export async function writeSessionsFile(
  fs: ArtifactFs,
  records: readonly SessionRecord[],
  options: WriteSessionsOptions = {},
): Promise<WriteSessionsReport> {
  const path = options.path ?? SESSIONS_FILE;
  const newline = options.newline ?? '\n';

  let existingText: string | null = null;
  if (await fs.exists(path)) {
    existingText = await fs.read(path);
  }
  const existing = parseSessionsLog(existingText ?? '');
  const kept = existing.records.length;

  // A shorter offer and a different offer are both refused.
  if (kept > records.length) {
    throw new SessionsShrinkError(path, kept, records.length);
  }
  for (let i = 0; i < kept; i += 1) {
    if (!sameSessionLine(existing.records[i]!, records[i]!)) {
      throw new SessionsShrinkError(path, kept, records.length, i);
    }
  }

  // Nothing new: no write, so the file's bytes and mtime stay as they are.
  const appended = serializeSessionsLog(records.slice(kept), { newline });
  if (appended === '') {
    return {
      path,
      written: false,
      lines: records.length,
      existingLines: kept,
      existingSkipped: existing.skipped,
    };
  }

  // The existing bytes, verbatim, then only what is new.
  const head = existingText ?? '';
  // KNOWN GAP: the inserted terminator is a literal `\n`, not `newline` (latent: no caller passes `\r\n`, and the parser reads
  // both). Pinned as-is by sessions.test.ts ("a review").
  const text = head === '' || head.endsWith('\n') ? `${head}${appended}` : `${head}\n${appended}`;

  await fs.writeAtomic(path, text);
  return {
    path,
    written: true,
    lines: records.length,
    existingLines: kept,
    existingSkipped: existing.skipped,
  };
}

/** One write's contribution, as counts rather than a delta, so the tracker can take a per-document net (docs/decisions.md). */
export interface SessionWrite {
  readonly docId: string;
  readonly wordsBefore: number;
  readonly wordsAfter: number;
}

/**
 * The append port, bound by the caller as `(request) => appendSession(store, request)`: this module must not import the runtime
 * store, which imports {@link SessionRecord} from here.
 */
export type SessionAppender = (request: {
  projectId: string;
  record: SessionRecord;
}) => Promise<void>;

export interface SessionTrackerOptions {
  readonly projectId: string;
  readonly append: SessionAppender;
  /** The clock seam: `startedAt` and `endedAt` are two separate reads of "now". */
  readonly now?: () => Date;
}

/** What a session has accumulated so far — what a status ring would read. */
export interface SessionProgress {
  readonly startedAt: string;
  readonly wordsWritten: number;
  readonly docIds: readonly string[];
}

export interface SessionTracker {
  /** Open a session. Throws if one is already open. */
  beginSession(): void;
  /** Record one write against the open session. Throws if none is open. */
  noteWrite(write: SessionWrite): void;
  /** Append the open session's line and close it. Null when none was open. */
  endSession(): Promise<SessionRecord | null>;
  /** The open session's running totals, or null. */
  pending(): SessionProgress | null;
  isOpen(): boolean;
}

/**
 * Turns a stream of writes into one JSON line per session.
 *
 * - One open session at a time, and both edges throw: a write with no session would be counted into a void, and an implicit end
 *   would make "which session was this?" a question about timing.
 * - `wordsWritten` is a per-document net floored at zero per document: deleting a scene is not −200 words, cannot cancel words
 *   added to another document, and a delete-and-retype is not 2 000 words written
 *   ([goals-progress.md §2.1](docs/architecture/goals-progress.md); docs/decisions.md).
 * - `docIds` is first-touch order with no repeats.
 * - An unclean close (a crash, a killed tab) loses the in-memory session: a line is only written once the session has ended.
 */
export function createSessionTracker(options: SessionTrackerOptions): SessionTracker {
  const now = options.now ?? (() => new Date());
  /** docId → the first count seen and the last count seen in this session. */
  const touched = new Map<string, { before: number; after: number }>();
  let startedAt: string | null = null;
  let order: string[] = [];

  function assertCount(value: number, what: string): void {
    if (Number.isInteger(value) && value >= 0) return;
    throw new Error(
      `${what} must be a whole number of words ≥ 0, got ${String(value)} — §9 counts words from the editor's document, and this log is kept, so a number it cannot sum must never reach it`,
    );
  }

  function wordsWritten(): number {
    let total = 0;
    for (const entry of touched.values()) {
      const net = entry.after - entry.before;
      if (net > 0) total += net;
    }
    return total;
  }

  function progress(): SessionProgress | null {
    if (startedAt === null) return null;
    return { startedAt, wordsWritten: wordsWritten(), docIds: [...order] };
  }

  return {
    beginSession(): void {
      if (startedAt !== null) {
        throw new Error(
          `a session is already open (started ${startedAt}); end it before beginning another — the log is one line per session, so an implicitly-ended one is a line with the wrong times in it`,
        );
      }
      startedAt = now().toISOString();
      touched.clear();
      order = [];
    },

    noteWrite(write: SessionWrite): void {
      if (startedAt === null) {
        throw new Error(
          `cannot count a write to "${write.docId}": no session is open — every write belongs to a session, or the words are counted into a void`,
        );
      }
      if (!isNonEmptyString(write.docId)) {
        throw new Error(`a session write needs a document id, got ${JSON.stringify(write.docId)}`);
      }
      assertCount(write.wordsBefore, `words before "${write.docId}"`);
      assertCount(write.wordsAfter, `words after "${write.docId}"`);
      const existing = touched.get(write.docId);
      if (existing) {
        existing.after = write.wordsAfter;
        return;
      }
      touched.set(write.docId, { before: write.wordsBefore, after: write.wordsAfter });
      order.push(write.docId);
    },

    async endSession(): Promise<SessionRecord | null> {
      if (startedAt === null) return null;
      const record: SessionRecord = {
        startedAt,
        endedAt: now().toISOString(),
        wordsWritten: wordsWritten(),
        docIds: [...order],
      };
      // Handed over before the session is forgotten, so a rejected append leaves it open to retry.
      await options.append({ projectId: options.projectId, record });
      startedAt = null;
      touched.clear();
      order = [];
      return record;
    },

    pending: progress,
    isOpen: () => startedAt !== null,
  };
}
