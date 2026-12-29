/** research.json in its runtime and folder home: first-create undo, and read-only files unrelated saves leave alone. */

import { afterEach, describe, expect, it } from 'vitest';
import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  executeAsync,
  type BusContext,
  type Command,
  type CommandRegistry,
} from '@caotang/bus';
import type { ResearchRecord } from '@caotang/sources';
import {
  addDocument,
  createEmptyManifest,
  createProjectCommandRegistry,
  createProjectState,
  MemoryArtifactFs,
  readProject,
  readSourceFile,
  writeProject,
  writeSourceFile,
  type ProjectState,
  type RuntimeStore,
} from '../src/index.js';
import { MemoryIndexedDb } from '../src/runtime/memory-idb.js';
import { openRuntimeStore, readProjectState, writeProjectState } from '../src/runtime/store.js';

const OPENED = new Date('2026-12-05T10:00:00.000Z');
const LATER = new Date('2026-12-05T11:00:00.000Z');
const TICK = 1_760_000_000_000;
const clock = { now: () => TICK };
const STAMP = new Date(TICK).toISOString();
const DB = 'caotang-research-home';
const PROJECT = 'p_9XK2M4Q7RZ';

function fixtureProject(): ProjectState {
  const manifest = createEmptyManifest('Research record', OPENED);
  manifest.project.id = PROJECT;
  const state = createProjectState(manifest);
  addDocument(state, { parentId: 'manuscript', title: 'Notes', body: 'A scene.', now: OPENED, id: 'n_7K2QX9M4A1' });
  return state;
}

function record(over: Partial<ResearchRecord> = {}): ResearchRecord {
  return {
    id: 'r_0123456789',
    kind: 'answer',
    title: 'Dropout measure',
    body: 'A claim.',
    citations: [],
    origin: 'writer',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

const opened: RuntimeStore[] = [];
async function openStore(factory: MemoryIndexedDb): Promise<RuntimeStore> {
  const store = await openRuntimeStore(factory, DB);
  opened.push(store);
  return store;
}
afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});

function harness() {
  const state = fixtureProject();
  const registry: CommandRegistry = createProjectCommandRegistry({ clock });
  const undo = createUndoStore({ dispatch: (command) => execute(command, bus, registry) });
  const bus: BusContext<ProjectState> = {
    state,
    view: createViewState(),
    read: () => state,
    undo,
    log: createActivityLog(),
    idempotency: createIdempotencyCache(),
    notify: () => {},
  };
  return {
    state,
    undo,
    async run(command: Command) {
      const result = await executeAsync(command, bus, registry);
      if (!result.ok) throw new Error(`${command.name} was refused: ${result.error.message}`);
      return result.value;
    },
  };
}

function command(name: Command['name'], params: Record<string, unknown>): Command {
  return { id: `cmd_${Math.random().toString(36).slice(2, 12)}`, name, params, issuedBy: 'user', createdAt: TICK };
}

const firstRecordCommands: readonly (readonly [Command['name'], Record<string, unknown>])[] = [
  ['research.save', { kind: 'answer', title: 'Dropout measure', body: 'A claim.', citations: [] }],
  ['research.gap', { title: 'Which instrument?', body: 'Still open.' }],
];

describe('research.json in the runtime store', () => {
  it.each(firstRecordCommands)('undoing the first record (%s) leaves nothing in the store after a flush and reopen', async (name, params) => {
    const store = await openStore(new MemoryIndexedDb());
    const h = harness();
    const outcome = await h.run(command(name, params));
    expect(h.state.research?.records).toHaveLength(1);
    await writeProjectState(store, h.state, { now: OPENED });
    expect((await readProjectState(store, PROJECT)).research?.records).toHaveLength(1);
    expect(h.undo.undo(outcome.undoGroupId!).ok).toBe(true);
    await writeProjectState(store, h.state, { now: LATER });
    const reopened = await readProjectState(store, PROJECT);
    expect(reopened.research?.records ?? []).toEqual([]);
  });

  it('leaves a newer-format research row untouched on an unrelated runtime save, and refuses an edit', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const newer = new TextEncoder().encode('{"version":2,"records":[]}\n');
    await writeSourceFile(store, PROJECT, 'research.json', newer);
    const openedState = await readProjectState(store, PROJECT);
    expect(openedState.research?.records).toEqual([]);
    await writeProjectState(store, openedState, { now: LATER });
    expect(await readSourceFile(store, PROJECT, 'research.json')).toEqual(newer);
    openedState.research!.records.push(record());
    await expect(writeProjectState(store, openedState, { now: LATER })).rejects.toMatchObject({ code: 'read-only' });
    expect(await readSourceFile(store, PROJECT, 'research.json')).toEqual(newer);
  });
});

describe('research.json in a folder', () => {
  it.each(firstRecordCommands)('undoing the first record (%s) leaves none after the next save and open', async (name, params) => {
    const fs = new MemoryArtifactFs();
    const h = harness();
    const outcome = await h.run(command(name, params));
    await writeProject(fs, h.state, { now: OPENED });
    expect((await readProject(fs)).state.research?.records).toHaveLength(1);
    expect(h.undo.undo(outcome.undoGroupId!).ok).toBe(true);
    await writeProject(fs, h.state, { now: LATER });
    expect((await readProject(fs)).state.research?.records ?? []).toEqual([]);
  });

  it('leaves a newer-format research file untouched on an unrelated folder save, and refuses an edit', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, fixtureProject(), { now: OPENED });
    const newer = new TextEncoder().encode('{"version":2,"records":[]}\n');
    await fs.writeBytesAtomic('research.json', newer);
    const openedState = (await readProject(fs)).state;
    expect(openedState.research?.records).toEqual([]);
    const saved = await writeProject(fs, openedState, { now: LATER });
    expect(saved.written).not.toContain('research.json');
    expect(await fs.readBytes('research.json')).toEqual(newer);
    openedState.research!.records.push(record());
    await expect(writeProject(fs, openedState, { now: LATER })).rejects.toMatchObject({ code: 'read-only' });
    expect(await fs.readBytes('research.json')).toEqual(newer);
  });

  it('saves an unrelated edit when research.json is unreadable text opened from a backup, and recovers it only on a record edit', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, fixtureProject(), { now: OPENED });
    const backup = new TextEncoder().encode(`${JSON.stringify({ version: 1, records: [record()] }, null, 2)}\n`);
    await fs.writeBytesAtomic('research.json.bak.1', backup);
    const damaged = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    await fs.writeBytesAtomic('research.json', damaged);
    const openedState = (await readProject(fs)).state;
    expect(openedState.research?.records.map((item) => item.id)).toEqual(['r_0123456789']);
    const doc = openedState.documents.get('n_7K2QX9M4A1')!;
    doc.body = 'A scene with one more line.';
    doc.revision += 1;
    const unrelated = await writeProject(fs, openedState, { now: LATER });
    expect(unrelated.written).toContain('docs/n_7K2QX9M4A1.md');
    expect(unrelated.written).not.toContain('research.json');
    expect(await fs.readBytes('research.json')).toEqual(damaged);
    openedState.research!.records.push(record({ id: 'r_BBBBBBBBBB', title: 'Second record' }));
    const changed = await writeProject(fs, openedState, { now: LATER });
    expect(changed.written).toContain('research.json');
    const saved = JSON.parse(new TextDecoder().decode(await fs.readBytes('research.json'))) as { records: { id: string }[] };
    expect(saved.records.map((item) => item.id)).toEqual(['r_0123456789', 'r_BBBBBBBBBB']);
  });
});
