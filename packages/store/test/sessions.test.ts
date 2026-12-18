/**
 * The `sessions.jsonl` appender — [project-format.md §1/§4 and §9 A5](docs/architecture/project-format.md),
 * [editor-engine.md §9](docs/architecture/editor-engine.md) and [command-bus.md §9](docs/architecture/command-bus.md). The claims
 * are tested as refusals and absences; word counts are supplied by the caller, as the editor counts them.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  MemoryArtifactFs,
  SessionsShrinkError,
  appendSession,
  createAutosave,
  createSessionTracker,
  deleteProject,
  isSessionRecord,
  parseSessionsLog,
  readSessions,
  serializeSessionRecord,
  serializeSessionsLog,
  writeDocumentBody,
  writeProjectState,
  writeSessionsFile,
  type RuntimeStore,
  type SessionRecord,
  type SessionTracker,
  type SessionWrite,
} from '../src/index.js';
import { closeOpenedStores, openTestStore, projectWith } from '../src/testing.js';
import { MemoryIndexedDb } from '../src/runtime/memory-idb.js';
import { SESSION_STORE } from '../src/runtime/store.js';

const DB = 'caotang-sessions-test';
const PROJECT = 'p_9XK2M4Q7RZ';
const OTHER = 'p_1AAAA2BBBB';
const SCENE = 'n_7K2QX9M4A1';
const CHAPTER = 'n_3W8RN2TQ6C';
const LOG = 'sessions.jsonl';

const SESSION_START = new Date('2026-09-30T04:40:00.000Z');
const SESSION_END = new Date('2026-09-30T05:05:00.000Z');

/** A clock the test moves by hand, so a session's two timestamps do not depend on how often the code asked the time. */
class ManualClock {
  constructor(private current: Date = SESSION_START) {}
  now = (): Date => this.current;
  advance(minutes: number): void {
    this.current = new Date(this.current.getTime() + minutes * 60_000);
  }
}

function record(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return { startedAt: SESSION_START.toISOString(), endedAt: SESSION_END.toISOString(), wordsWritten: 0, docIds: [], ...overrides };
}

const write = (docId: string, wordsBefore: number, wordsAfter: number): SessionWrite => ({ docId, wordsBefore, wordsAfter });

afterEach(closeOpenedStores);

async function freshStore(): Promise<{ factory: MemoryIndexedDb; store: RuntimeStore }> {
  const factory = new MemoryIndexedDb();
  return { factory, store: await openTestStore(factory, DB) };
}

/** The production binding, composed the way an app would compose it. */
function trackerFor(store: RuntimeStore, now: () => Date = new ManualClock().now): SessionTracker {
  return createSessionTracker({ projectId: PROJECT, append: (request) => appendSession(store, request), now });
}

/** One whole session: begin, the writes, end. */
async function session(tracker: SessionTracker, ...writes: SessionWrite[]): Promise<SessionRecord | null> {
  tracker.beginSession();
  for (const each of writes) tracker.noteWrite(each);
  return tracker.endSession();
}

/** Plants log rows directly in the backing store, past the appender. */
function plant(factory: MemoryIndexedDb, ...rows: [index: number, storedIndex: number, record: SessionRecord][]): void {
  const backing = factory.dataFor(DB)?.stores.get(SESSION_STORE);
  for (const [index, storedIndex, planted] of rows) backing?.put([PROJECT, index], { projectId: PROJECT, index: storedIndex, record: planted });
}

const wordsOf = (rows: readonly SessionRecord[]): number[] => rows.map((row) => row.wordsWritten);

describe('§9 A5 — one JSON line per session', () => {
  it('three writes in one sitting are one line, byte-exact', async () => {
    // A5's unit is a session, not a write: a per-write appender would give three lines, the shape §2.1's day-sum breaks on.
    const { store } = await freshStore();
    const clock = new ManualClock();
    const tracker = trackerFor(store, clock.now);

    tracker.beginSession();
    tracker.noteWrite(write(SCENE, 100, 180));
    tracker.noteWrite(write(SCENE, 180, 240));
    tracker.noteWrite(write(CHAPTER, 50, 50));
    clock.advance(25);
    await tracker.endSession();

    const rows = await readSessions(store, PROJECT);
    expect(rows).toHaveLength(1);
    // Exact bytes: A5 fixes the field order. 240 − 100 for the scene, and 0 for the chapter opened and not changed.
    expect(serializeSessionRecord(rows[0]!)).toBe(
      `{"startedAt":"${SESSION_START.toISOString()}","endedAt":"${SESSION_END.toISOString()}",` +
        `"wordsWritten":140,"docIds":["${SCENE}","${CHAPTER}"]}`,
    );
  });

  it('a document written to fifty times is listed once, in first-touch order', async () => {
    const { store } = await freshStore();

    const ended = await session(trackerFor(store), write(SCENE, 0, 10), write(CHAPTER, 0, 5), write(SCENE, 10, 20));

    // Per-document nets, 20 + 5: a sum of per-write deltas would give 15, a whole-key comparison 20 or 25.
    expect(ended?.docIds).toEqual([SCENE, CHAPTER]);
    expect(ended?.wordsWritten).toBe(25);
  });

  it('wordsWritten is a per-document net, floored at zero per document', async () => {
    // Grew one scene by 500, cut 200 from it, left another alone: 300 written, not 700 because two writes happened.
    const { store } = await freshStore();

    const ended = await session(trackerFor(store), write(SCENE, 1000, 1500), write(SCENE, 1500, 1300), write(CHAPTER, 400, 400));

    expect(ended?.wordsWritten).toBe(300);
    // A delete-only document is still named: the writer was in it.
    expect(ended?.docIds).toEqual([SCENE, CHAPTER]);
  });

  it('a session that only deletes records zero, never a negative count', async () => {
    // §2.1 adds this straight into a day total, where a negative would move a progress ring backwards for editing.
    const { store } = await freshStore();

    const ended = await session(trackerFor(store), write(SCENE, 900, 700));

    expect(ended?.wordsWritten).toBe(0);
    expect(ended?.docIds).toEqual([SCENE]);
  });

  it('a session with no writes at all is still a line, with no ids and no words', async () => {
    // Opening a project and closing it is a real sitting: a zero is a fact, not a gap.
    const { store } = await freshStore();
    const clock = new ManualClock();
    const tracker = trackerFor(store, clock.now);

    tracker.beginSession();
    clock.advance(25);
    const ended = await tracker.endSession();

    expect(ended).toEqual(record());
    expect(await readSessions(store, PROJECT)).toHaveLength(1);
  });

  it('refuses a write with no session open, and a second session while one is open', async () => {
    const { store } = await freshStore();
    const tracker = trackerFor(store);

    expect(() => tracker.noteWrite(write(SCENE, 0, 5))).toThrow(/no session is open/);

    tracker.beginSession();
    expect(() => tracker.beginSession()).toThrow(/already open/);
  });

  it('refuses a word count that could not be summed', async () => {
    const { store } = await freshStore();
    const tracker = trackerFor(store);
    tracker.beginSession();

    expect(() => tracker.noteWrite(write(SCENE, 0, 1.5))).toThrow(/whole number of words/);
    expect(() => tracker.noteWrite(write(SCENE, 0, -3))).toThrow(/whole number of words/);
    expect(() => tracker.noteWrite(write('', 0, 3))).toThrow(/needs a document id/);
    // None of those writes were counted, so the session still ends honestly.
    expect((await tracker.endSession())?.wordsWritten).toBe(0);
  });

  it('keeps the session open when the append fails, so the words are not lost', async () => {
    const tracker = createSessionTracker({ projectId: PROJECT, append: () => Promise.reject(new Error('store is closed')) });
    tracker.beginSession();
    tracker.noteWrite(write(SCENE, 0, 700));
    await expect(tracker.endSession()).rejects.toThrow(/store is closed/);
    expect(tracker.isOpen()).toBe(true);
    expect(tracker.pending()?.wordsWritten).toBe(700);
  });
});

describe('§4 — append-only, never rewritten', () => {
  it('three sessions are three lines, and the first two are byte-identical afterwards', async () => {
    const { store } = await freshStore();
    const tracker = trackerFor(store);

    const ended: string[] = [];
    for (let n = 0; n < 3; n += 1) ended.push(serializeSessionRecord((await session(tracker, write(SCENE, n * 10, n * 10 + 25)))!));

    expect((await readSessions(store, PROJECT)).map(serializeSessionRecord)).toEqual(ended);
  });

  it('reads back in append order past the ninth line', async () => {
    // `[projectId, 10]` sorts before `[projectId, 2]` under a whole-key string comparison, so the count is the load-bearing half.
    const { store } = await freshStore();
    const tracker = trackerFor(store);

    for (let n = 0; n < 12; n += 1) await session(tracker, write(SCENE, 0, n + 1));

    const rows = await readSessions(store, PROJECT);
    expect(rows).toHaveLength(12);
    expect(wordsOf(rows)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(MemoryIndexedDb.cmp([PROJECT, 2], [PROJECT, 10])).toBeLessThan(0);
  });

  it('continues after the highest existing line, and rewrites none of them', async () => {
    // Numbering from the row *count* would land the new line on a taken index of a log with a gap in it.
    const { factory, store } = await freshStore();
    plant(
      factory,
      [0, 0, record({ startedAt: '2026-01-01T00:00:00.000Z', wordsWritten: 11 })],
      [5, 5, record({ startedAt: '2025-01-01T00:00:00.000Z', wordsWritten: 7 })],
    );

    await session(trackerFor(store), write(SCENE, 0, 3));

    expect(wordsOf(await readSessions(store, PROJECT))).toEqual([11, 7, 3]);
  });

  it('a taken line number is a refusal, not an overwrite', async () => {
    // Pins `add` over `put` (docs/decisions.md): reverting to `put` leaves every other test green. A row whose stored `index`
    // disagrees with its key (a partial import, a hand-repaired store) makes the next index collide with a line on disk.
    const { factory, store } = await freshStore();
    const planted = record({ startedAt: '2025-01-01T00:00:00.000Z', wordsWritten: 99 });
    plant(factory, [0, 0, planted], [1, -1, planted]);

    const tracker = trackerFor(store);
    tracker.beginSession();
    tracker.noteWrite(write(SCENE, 0, 4));

    // The session stays open so the words are not lost, and both planted lines are still there.
    await expect(tracker.endSession()).rejects.toThrow(/ConstraintError|already exists/i);
    expect(tracker.isOpen()).toBe(true);
    expect(wordsOf(await readSessions(store, PROJECT))).toEqual([99, 99]);
  });

  it('two connections ending a session at once both land, on distinct lines', async () => {
    // A line number chosen before the transaction opened would be "0" for both, and one session would overwrite the other.
    const { store, factory } = await freshStore();
    const second = await openTestStore(factory, DB);

    const a = trackerFor(store);
    const b = trackerFor(second);
    a.beginSession();
    b.beginSession();
    a.noteWrite(write(SCENE, 0, 100));
    b.noteWrite(write(SCENE, 0, 200));

    await Promise.all([a.endSession(), b.endSession()]);

    const rows = await readSessions(store, PROJECT);
    expect(rows).toHaveLength(2);
    expect(wordsOf(rows).sort()).toEqual([100, 200]);
  });

  it('a refused append leaves the log exactly as it was', async () => {
    const { store } = await freshStore();
    await session(trackerFor(store), write(SCENE, 0, 42));

    await expect(appendSession(store, { projectId: PROJECT, record: record({ wordsWritten: -1, docIds: [] }) }))
      .rejects.toThrow(/not a sessions.jsonl record/);
    await expect(appendSession(store, { projectId: PROJECT, record: record({ wordsWritten: 1.5 }) }))
      .rejects.toThrow(/not a sessions.jsonl record/);

    expect(wordsOf(await readSessions(store, PROJECT))).toEqual([42]);
  });

  it('deleting a project takes its session lines with it, and no other project’s', async () => {
    const { factory, store } = await freshStore();
    for (const projectId of [PROJECT, OTHER]) {
      await writeProjectState(store, projectWith({ title: 'Project', now: SESSION_START, projectId }), { now: SESSION_START });
      await appendSession(store, { projectId, record: record({ docIds: [SCENE] }) });
    }

    expect(await deleteProject(store, PROJECT)).toBe(true);
    expect(await readSessions(store, PROJECT)).toEqual([]);
    expect(await readSessions(store, OTHER)).toHaveLength(1);
    const left = factory.rawRecords(DB, SESSION_STORE) as { projectId: string }[];
    expect(left.map((row) => row.projectId)).toEqual([OTHER]);
  });

  it('keeps two projects’ logs apart in one store', async () => {
    const { store } = await freshStore();
    await appendSession(store, { projectId: PROJECT, record: record({ wordsWritten: 1 }) });
    await appendSession(store, { projectId: OTHER, record: record({ wordsWritten: 2 }) });
    await appendSession(store, { projectId: PROJECT, record: record({ wordsWritten: 3 }) });

    expect(wordsOf(await readSessions(store, PROJECT))).toEqual([1, 3]);
    expect(wordsOf(await readSessions(store, OTHER))).toEqual([2]);
  });
});

describe('§4 — the file is a projection, and it never shortens', () => {
  it('one line per record, each terminated, with LF by default', () => {
    const text = serializeSessionsLog([record({ wordsWritten: 5, docIds: [SCENE] }), record({ wordsWritten: 9, docIds: [] })]);
    expect(text).toBe(
      `{"startedAt":"${SESSION_START.toISOString()}","endedAt":"${SESSION_END.toISOString()}","wordsWritten":5,"docIds":["${SCENE}"]}\n` +
        `{"startedAt":"${SESSION_START.toISOString()}","endedAt":"${SESSION_END.toISOString()}","wordsWritten":9,"docIds":[]}\n`,
    );
  });

  it('reads a log back, skipping blank lines without counting them as losses', async () => {
    // The expectations are read from the store rather than re-typed, so this cannot pass by two mistakes cancelling.
    const { store } = await freshStore();
    const tracker = trackerFor(store);
    for (let n = 1; n <= 2; n += 1) await session(tracker, write(SCENE, 0, n * 10));
    const rows = await readSessions(store, PROJECT);
    const text = serializeSessionsLog(rows);

    expect(parseSessionsLog(text)).toEqual({ records: rows, skipped: 0 });
    // A trailing newline, a blank line and a CRLF file are all the same log.
    expect(parseSessionsLog(`${text}\n\n`).records).toEqual(rows);
    expect(parseSessionsLog(text.replace(/\n/g, '\r\n')).records).toEqual(rows);
  });

  it('counts a corrupt line and keeps the rest, because stats never block a load', () => {
    // §1's loaders ignore what they cannot use, and the count is how anyone finds out that a line was lost.
    const good = serializeSessionRecord(record({ wordsWritten: 3, docIds: [] }));
    const parsed = parseSessionsLog([good, '{"startedAt":"2026-09-30T04:40:00.000Z"', good, 'not json at all', ''].join('\n'));
    expect(wordsOf(parsed.records)).toEqual([3, 3]);
    expect(parsed.skipped).toBe(2);
  });

  it('writes the file once, and leaves identical bytes alone afterwards', async () => {
    const fs = new MemoryArtifactFs();
    const records = [record({ wordsWritten: 12, docIds: [SCENE] })];

    expect(await writeSessionsFile(fs, records)).toMatchObject({ written: true, lines: 1, existingLines: 0 });
    expect(await fs.read(LOG)).toBe(serializeSessionsLog(records));

    expect((await writeSessionsFile(fs, records)).written).toBe(false);
  });

  it('refuses to write a file that holds more lines than the export offers', async () => {
    // §4: "never rewritten". A history *behind* the file's (a cleared store, a folder shared by two machines) would truncate it.
    const fs = new MemoryArtifactFs();
    const three = [1, 2, 3].map((n) => record({ wordsWritten: n, docIds: [SCENE] }));
    await writeSessionsFile(fs, three);
    const before = await fs.read(LOG);

    await expect(writeSessionsFile(fs, three.slice(0, 2))).rejects.toThrow(SessionsShrinkError);
    expect(await fs.read(LOG)).toBe(before);
  });

  it('creates no file for a project with no sessions', async () => {
    // An empty file would claim that sessions were recorded and there were none.
    const fs = new MemoryArtifactFs();
    expect(await writeSessionsFile(fs, [])).toMatchObject({ written: false, lines: 0 });
    expect(await fs.exists(LOG)).toBe(false);
  });
});

describe('§4 — the guard compares histories, and no byte already written is rewritten', () => {
  /** A torn line: a record cut off mid-write, which the writer must not resolve by deleting it. */
  const DAMAGED = '{"startedAt":"2026-09-30T04:40:00.000Z"';

  /** Two readable records with the damaged line between them, written as the file. */
  async function damagedLog() {
    const fs = new MemoryArtifactFs();
    const records = [record({ wordsWritten: 1 }), record({ wordsWritten: 2 })];
    const planted = [serializeSessionRecord(records[0]!), DAMAGED, serializeSessionRecord(records[1]!), ''].join('\n');
    await fs.writeAtomic(LOG, planted);
    return { fs, records, planted };
  }

  it('a damaged line survives the export that offers the readable ones unchanged', async () => {
    // A guard that compared counts (`2 > 2`) went ahead and destroyed the damaged line while reporting `existingSkipped: 1`.
    const { fs, records, planted } = await damagedLog();

    const report = await writeSessionsFile(fs, records);

    expect(await fs.read(LOG)).toBe(planted);
    expect(report).toMatchObject({ written: false, existingSkipped: 1 });
  });

  it('a new line goes after the damaged one, which does not move', async () => {
    // Re-serializing what parsed would drop the damaged line; appending before it would misplace the new session.
    const { fs, records, planted } = await damagedLog();

    const third = record({ wordsWritten: 3 });
    const report = await writeSessionsFile(fs, [...records, third]);

    expect(await fs.read(LOG)).toBe(planted + `${serializeSessionRecord(third)}\n`);
    expect(parseSessionsLog(await fs.read(LOG)).records).toEqual([...records, third]);
    expect(report).toMatchObject({ written: true, lines: 3, existingSkipped: 1 });
  });

  it('a file of nothing but damaged lines is not emptied by an export that has none', async () => {
    const fs = new MemoryArtifactFs();
    const planted = `${DAMAGED}\nalso not json at all\n`;
    await fs.writeAtomic(LOG, planted);

    const report = await writeSessionsFile(fs, []);

    expect(await fs.read(LOG)).toBe(planted);
    expect(report).toMatchObject({ written: false, lines: 0, existingSkipped: 2 });
  });

  it('refuses a history of the same length that is not the same history', async () => {
    // Three lines offered to a file of three pass a count, and would replace recorded history with a different one.
    const fs = new MemoryArtifactFs();
    const onDisk = [1, 2, 3].map((words) => record({ wordsWritten: words }));
    await writeSessionsFile(fs, onDisk);
    const before = await fs.read(LOG);

    await expect(writeSessionsFile(fs, [...onDisk.slice(0, 2), record({ wordsWritten: 99 })])).rejects.toThrow(/line 3/);
    expect(await fs.read(LOG)).toBe(before);
  });

  it('a key order this build does not write is a difference of spelling, not of history', async () => {
    // Compared field by field: a byte comparison would refuse this export forever, and the line keeps its own spelling.
    const fs = new MemoryArtifactFs();
    const only = record({ wordsWritten: 5, docIds: [SCENE] });
    const handWritten = `{"endedAt":"${only.endedAt}","startedAt":"${only.startedAt}","wordsWritten":5,"docIds":["${SCENE}"]}\n`;
    await fs.writeAtomic(LOG, handWritten);

    expect(await writeSessionsFile(fs, [only])).toMatchObject({ written: false });
    expect(await fs.read(LOG)).toBe(handWritten);
  });

  it('an unterminated last line does not swallow the line appended after it', async () => {
    const fs = new MemoryArtifactFs();
    const first = record({ wordsWritten: 1 });
    await fs.writeAtomic(LOG, `${serializeSessionRecord(first)}\n${DAMAGED}`);

    const second = record({ wordsWritten: 2 });
    const report = await writeSessionsFile(fs, [first, second]);

    const after = await fs.read(LOG);
    expect(after.startsWith(`${serializeSessionRecord(first)}\n${DAMAGED}\n`)).toBe(true);
    expect(parseSessionsLog(after).records).toEqual([first, second]);
    expect(report).toMatchObject({ written: true, existingLines: 1, existingSkipped: 1 });
  });

  // Two pins for the KNOWN GAPs in sessions.ts: a claim the code does not deliver, next to a guard that works.

  it('names the line that differs, which it once did not', async () => {
    // `divergesAt` indexes the parsed records, so each damaged line above the divergence makes the named line one too low.
    const fs = new MemoryArtifactFs();
    const recs = [record({ wordsWritten: 1 }), record({ wordsWritten: 2 }), record({ wordsWritten: 3 })];
    const damaged = ['{"startedAt":"2026-09-30T04:40:00.000Z"a', '{"startedAt":"2026-09-30T04:40:00.000Z"b'];
    const planted = [...damaged, ...recs.map((r) => serializeSessionRecord(r)), ''].join('\n');
    await fs.writeAtomic(LOG, planted);

    // Lines 1 and 2 are damaged, lines 3–5 the records. The divergence is the third record, physical line 5, and the message
    // names line 3: right for the export, wrong for the file.
    let caught: unknown;
    try {
      await writeSessionsFile(fs, [recs[0]!, recs[1]!, record({ wordsWritten: 999 })]);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SessionsShrinkError);
    const error = caught as SessionsShrinkError;
    expect(error.divergesAt).toBe(2);
    expect(error.message).toMatch(/its line 3 is not the line the export offers/);
    // Asserted so the gap cannot close silently: the named line holds the first record, the differing one is two further down.
    const physical = planted.split('\n');
    expect(parseSessionsLog(physical[2]!).records[0]!.wordsWritten).toBe(1);
    expect(parseSessionsLog(physical[4]!).records[0]!.wordsWritten).toBe(3);

    // The guarantee that actually matters is unaffected by the wrong pointer.
    expect(await fs.read(LOG)).toBe(planted);
  });

  it('appends with the newline it was asked for, except for the one byte it hardcodes', async () => {
    // The terminator inserted after an unterminated line is a literal `\n` even with `newline: '\r\n'`.
    const fs = new MemoryArtifactFs();
    const first = record({ wordsWritten: 1 });
    // A timestamp no record carries, so locating this line cannot land inside a real one.
    const damaged = '{"startedAt":"2026-01-02T03:04:05.000Z"';
    await fs.writeAtomic(LOG, `${serializeSessionRecord(first)}\n${damaged}`);

    await writeSessionsFile(fs, [first, record({ wordsWritten: 2 })], { newline: '\r\n' });

    const after = await fs.read(LOG);
    const at = after.indexOf(damaged) + damaged.length;
    // The one hardcoded byte, a bare LF; the appended line itself honours the option; and the mixed file still reads.
    expect(after.slice(at, at + 2)).toBe('\n{');
    expect(after.endsWith('\r\n')).toBe(true);
    const parsed = parseSessionsLog(after);
    expect(wordsOf(parsed.records)).toEqual([1, 2]);
    expect(parsed.skipped).toBe(1);
  });
});

describe('editor-engine §9 / command-bus §9 — a side-effect of doc.write, not a command', () => {
  it('a flushed write is counted, and an unchanged one is not', async () => {
    // §9: "Session-target progress reads sessions.jsonl (appender side-effect of doc.write)". The scheduler flushes, the caller
    // tells the tracker what the store committed, and the tracker writes one line; the tracker is the subscriber, not the counter.
    const { store } = await freshStore();
    const state = projectWith({ now: SESSION_START, projectId: PROJECT });
    state.documents.set(SCENE, { id: SCENE, body: '', revision: 0 });
    await writeProjectState(store, state, { now: SESSION_START });

    // A debounce that never fires, so the only flush is the one the test asks for.
    const neverArms = { setTimeout: () => 1, clearTimeout: () => undefined };
    const wordCount = (body: string): number => body.split(/\s+/).filter(Boolean).length;
    const autosave = createAutosave({
      source: 'store',
      store,
      projectId: PROJECT,
      debounceMs: 0,
      clock: neverArms,
      write: (request) => writeDocumentBody(store, request),
    });
    autosave.open(SCENE, { body: '', revision: 0 });

    const tracker = trackerFor(store);
    tracker.beginSession();
    autosave.noteEdit(SCENE, 'the ferry was late');
    const [flushed] = await autosave.flush();
    expect(flushed!.outcome).toBe('saved');
    tracker.noteWrite(write(SCENE, 0, wordCount('the ferry was late')));

    // An edit that changes nothing is not a write, so it is not counted.
    autosave.noteEdit(SCENE, 'the ferry was late');
    const [idle] = await autosave.flush();
    expect(idle!.outcome).toBe('unchanged');

    const ended = await tracker.endSession();
    expect(ended?.wordsWritten).toBe(4);
    expect(ended?.docIds).toEqual([SCENE]);
    expect(await readSessions(store, PROJECT)).toEqual([ended]);
  });

  it('a record is a record: the type guard accepts A5 and rejects everything else', () => {
    // Tolerant where a future build's timestamp is still history; strict where summing depends on it.
    for (const good of [record(), record({ startedAt: 'sometime' }), record({ docIds: [] })]) expect(isSessionRecord(good)).toBe(true);
    const bad: unknown[] = [
      { ...record(), wordsWritten: '12' },
      { ...record(), wordsWritten: 1.5 },
      { ...record(), wordsWritten: -1 },
      { ...record(), docIds: 'n_1' },
      { ...record(), docIds: [1] },
      { ...record(), startedAt: '' },
      null,
    ];
    for (const value of bad) expect(isSessionRecord(value), JSON.stringify(value)).toBe(false);
  });
});
