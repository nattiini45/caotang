import { gate, standInDomEvents } from './agent-rig.js';
import { expect, IDS, project, sleep, test } from './fixtures.js';

import { MemoryIndexedDb, openRuntimeStore, writeProjectState } from '../../packages/store/src/index.js';
import { emptyCoherenceFile, type CoherenceFile } from '../../packages/coherence/src/index.js';

import { shadowOf } from '../../apps/desktop/src/app/persistence-plan.js';
import { CoherenceFolderError, ProjectSession } from '../../apps/desktop/src/app/session.js';

// The save indicator reads the store, and a findings write is not in the store until it lands. So the indicator must read saving
// while a findings write is queued or running, and a failed findings write must not read as saved (coherence.md §3, §8).

standInDomEvents();

/**
 * A session on a fresh in-memory store that holds the fixture project, as the lifecycle makes one, whose findings (`file`, or none)
 * save through `save` and attach to a folder through `attachFolder`.
 */
async function savingSession(
  save: (file: CoherenceFile) => Promise<void>,
  extra: { file?: CoherenceFile; attachFolder?: () => Promise<void> } = {},
): Promise<ProjectSession> {
  const state = project();
  const store = await openRuntimeStore(new MemoryIndexedDb());
  await writeProjectState(store, state);
  const session = new ProjectSession({ store, projectId: state.manifest.project.id, state, shadow: shadowOf(state) });
  session.attachCoherence({ file: extra.file ?? emptyCoherenceFile(), writable: true, notices: [] }, { save, attachFolder: extra.attachFolder ?? (async () => {}) });
  return session;
}

const diskFull = async (): Promise<void> => {
  throw new Error('the disk is full');
};

const CHANGED: CoherenceFile = { ...emptyCoherenceFile(), sceneMeta: { [IDS.sceneA]: { dayOffset: 4 } } };

test('only browser findings failures offer a save retry, not folder conflicts', async () => {
  for (const [error, retryable] of [[new Error('the disk is full'), true], [new CoherenceFolderError('changed by another program'), false]] as const) {
    const session = await savingSession(async () => { throw error; });
    expect(session.coherenceStatus().canRetrySave).toBe(false);
    session.applyCoherenceFile(CHANGED);
    await session.settle();
    expect(session.coherenceStatus().saveFailure).toContain(error.message);
    expect(session.coherenceStatus().canRetrySave).toBe(retryable);
    await session.close();
  }
});

test.describe('the save indicator and a findings save (coherence.md §3)', () => {
  test('reads saving while a findings save is in flight, and saved only once the save has landed', async ({ track }) => {
    const landing = gate();
    const saved: CoherenceFile[] = [];
    const session = track(
      await savingSession(async (file) => {
        await landing.opened;
        saved.push(file);
      }),
    );

    session.applyCoherenceFile(CHANGED);
    // The project's own write lands in the store meanwhile; the findings write is still held.
    await sleep(50);
    expect(saved).toHaveLength(0);
    expect(session.saveState()).toBe('saving');

    landing.open();
    await session.settle();
    expect(saved).toEqual([CHANGED]);
    expect(session.saveState()).toBe('saved');
  });

  test('a findings save that fails reads failed, not saved, and the findings tab says why', async ({ track }) => {
    const session = track(await savingSession(diskFull));

    session.applyCoherenceFile(CHANGED);
    await session.settle();
    expect(session.saveState()).toBe('failed');
    expect(session.coherenceStatus().saveFailure).toContain('the disk is full');
  });

  test('a later findings save that lands clears the failure and reads saved again', async ({ track }) => {
    let attempts = 0;
    const session = track(await savingSession(async () => (attempts += 1) === 1 ? diskFull() : undefined));

    session.applyCoherenceFile(CHANGED);
    await session.settle();
    expect(session.saveState()).toBe('failed');

    session.applyCoherenceFile({ ...CHANGED, sceneMeta: { [IDS.sceneA]: { dayOffset: 6 } } });
    await session.settle();
    expect(session.coherenceStatus().saveFailure).toBeNull();
    expect(session.saveState()).toBe('saved');
  });

  test('a failed findings save is tried again on the next change, even one that changes only text', async ({ track }) => {
    const saved: CoherenceFile[] = [];
    let attempts = 0;
    const session = track(
      await savingSession(async (file) => {
        attempts += 1;
        if (attempts === 1) await diskFull();
        saved.push(file);
      }),
    );

    session.applyCoherenceFile(CHANGED);
    await session.settle();
    expect(session.saveState()).toBe('failed');

    // The findings are as they were; only the text changes, and the save that failed runs again.
    session.dispatch('doc.write', { docId: IDS.sceneA, body: 'Typed after the failure.' });
    await session.settle();
    expect(attempts).toBe(2);
    expect(saved).toEqual([CHANGED]);
    expect(session.coherenceStatus().saveFailure).toBeNull();
    expect(session.saveState()).toBe('saved');
  });

  test('a findings write to a folder that fails is named on the findings tab, and the save indicator still reads saved', async ({ track }) => {
    const readOnly = async (): Promise<void> => {
      throw new Error('the folder is read-only');
    };
    const session = track(await savingSession(async () => {}, { file: CHANGED, attachFolder: readOnly }));

    await session.attachCoherenceFolder({} as never);
    await session.settle();
    expect(session.coherenceStatus().saveFailure).toContain('could not be saved to the folder');
    expect(session.saveState()).toBe('saved');
  });
});
