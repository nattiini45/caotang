/**
 * The writing-session log, end to end inside the store: an autosave flush that stores
 * a change is counted into the open session, the session ends, and the artifact's
 * `sessions.jsonl` is written and reads back as one line. Nothing here is a stand-in
 * for the session: the tracker, the autosave and the writer are the store's own.
 *
 * What this does not cover is the desktop app calling this path. apps/desktop does
 * not yet pass a tracker to `createAutosave` or begin and end a session around the
 * editor, so in the running app the log stays empty. That caller is out of this
 * package's scope and is listed in the known gaps.
 */
import { describe, expect, it } from 'vitest';

import {
  createAutosave,
  createSessionTracker,
  MemoryArtifactFs,
  parseSessionsLog,
  writeSessionsFile,
  type SessionRecord,
} from '../src/index.js';
import { projectWith } from '../src/testing.js';

const NOW = new Date('2026-10-02T15:00:00.000Z');

/** One scene holding `body`, a tracker that appends to a plain array, and an autosave that writes into the state. */
function writingSession(body: string) {
  const state = projectWith({ title: 'The Lighthouse Keeper', now: NOW, nodes: [{ title: 'The Landing', body }] });
  const docId = state.manifest.tree.find((node) => node.title === 'The Landing')!.id;
  const projectId = state.manifest.project.id;

  // The artifact's log is built from what the tracker appends, as the runtime store would hand it over.
  // would hand it over. Here the append is a plain array.
  const appended: SessionRecord[] = [];
  const tracker = createSessionTracker({
    projectId,
    append: ({ record }) => {
      appended.push(record);
      return Promise.resolve();
    },
    now: () => NOW,
  });

  // The document write path: store the body, bump the revision, and report whether anything changed, which the tracker counts.
  // anything changed, which is what the tracker counts.
  const autosave = createAutosave({
    projectId,
    source: 'write',
    debounceMs: 0,
    sessions: tracker,
    write: ({ docId: id, body: next }) => {
      const record = state.documents.get(id)!;
      const changed = record.body !== next;
      if (changed) {
        record.body = next;
        record.revision += 1;
      }
      return Promise.resolve({ revision: record.revision, changed });
    },
  });
  autosave.open(docId, { body, revision: 0 });
  return { docId, appended, tracker, autosave };
}

describe('a writing session reaches sessions.jsonl (end to end)', () => {
  it('counts a saved write into the session, ends it, and reads back as one line', async () => {
    const { docId, appended, tracker, autosave } = writingSession('one two three');

    tracker.beginSession();
    autosave.noteEdit(docId, 'one two three four five');
    await autosave.flush(docId);

    const ended = await tracker.endSession();
    expect(ended?.wordsWritten).toBe(2);
    expect(ended?.docIds).toEqual([docId]);
    expect(appended).toHaveLength(1);

    const fs = new MemoryArtifactFs();
    await writeSessionsFile(fs, appended);
    const text = fs.snapshot()['sessions.jsonl']!;
    expect(text.trimEnd().split('\n')).toHaveLength(1);
    expect(parseSessionsLog(text).records).toEqual([ended]);
  });

  it('counts nothing for a flush outside a session, so the log holds only sessions', async () => {
    const { docId, appended, tracker, autosave } = writingSession('steady');

    autosave.noteEdit(docId, 'steady and then some');
    await autosave.flush(docId);

    expect(await tracker.endSession()).toBeNull();
    expect(appended).toHaveLength(0);
  });
});
