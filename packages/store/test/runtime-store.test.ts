/**
 * The IndexedDB runtime store — [project-format.md §4 and §8](docs/architecture/project-format.md). Where a claim is "one
 * transaction", the test fails the transaction and looks for survivors.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MemoryArtifactFs,
  addDocument,
  addFolder,
  exportProjectZip,
  getBody,
  getRevision,
  importProjectZip,
  moveNode,
  nodeById,
  readProject,
  setBody,
  writeProject,
  type ProjectState,
} from '../src/index.js';
import { MemoryIndexedDb } from '../src/runtime/memory-idb.js';
import { closeOpenedStores, openTestStore, projectWith } from '../src/testing.js';
import {
  DOCUMENT_STORE,
  PROJECT_STORE,
  DocumentExistsError,
  ProjectNotFoundError,
  RevisionConflictError,
  commitProject,
  deleteProject,
  guarded,
  isAbortEcho,
  listProjectIds,
  readProjectState,
  writeDocumentBody,
  writeProjectState,
  type ProjectCommit,
  type RuntimeStore,
} from '../src/runtime/store.js';

const OPENED = new Date('2026-09-30T02:00:00.000Z');
const EDITED = new Date('2026-09-30T02:15:00.000Z');

const DB = 'caotang-test';
const PROJECT = 'p_9XK2M4Q7RZ';
const SECOND = 'p_2SECONDPROJ';
const LANDING = 'n_7K2QX9M4A1';
const KEEPER = 'n_3W8RN2TQ6C';
const STORM = 'n_5T4WQ8JR2M';

/** A project with pinned ids (the tests assert on stored keys): the three fixed roots, plus two scenes under `manuscript`. */
function fixtureProject(): ProjectState {
  return projectWith({
    now: OPENED,
    projectId: PROJECT,
    nodes: [
      { title: 'The Landing', body: 'The ferry was late, as always.', id: LANDING },
      { title: 'The Keeper', body: 'He counted the ships.', id: KEEPER },
    ],
  });
}

/** The fixture with a new scene, The Storm, added (and, with `move`, reordered): a commit's next manifest. */
function withStorm(move = true): ProjectState {
  const next = fixtureProject();
  addDocument(next, { parentId: 'manuscript', title: 'The Storm', body: 'Weather.', now: EDITED, id: STORM });
  if (move) moveNode(next, STORM, { parentId: 'manuscript', order: 5 });
  return next;
}

afterEach(closeOpenedStores);

/** An open store over a private in-memory database, torn down after the test. */
async function freshStore(): Promise<{ factory: MemoryIndexedDb; store: RuntimeStore }> {
  const factory = new MemoryIndexedDb();
  return { factory, store: await openTestStore(factory, DB) };
}

/** A fresh store holding the fixture project. */
async function storedFixture(): Promise<{ factory: MemoryIndexedDb; store: RuntimeStore; state: ProjectState }> {
  const { factory, store } = await freshStore();
  const state = fixtureProject();
  await writeProjectState(store, state, { now: OPENED });
  return { factory, store, state };
}

function write(store: RuntimeStore, docId: string, body: string, expectedRevision?: number) {
  return writeDocumentBody(store, { projectId: PROJECT, docId, body, expectedRevision });
}

function commit(store: RuntimeStore, change: Partial<ProjectCommit> = {}): Promise<void> {
  return commitProject(store, { projectId: PROJECT, manifest: fixtureProject().manifest, now: EDITED, ...change });
}

/** Both object stores' rows, read past the store's own read path. */
function rawRows(factory: MemoryIndexedDb) {
  return { projects: factory.rawRecords(DB, PROJECT_STORE), documents: factory.rawRecords(DB, DOCUMENT_STORE) };
}

const reload = (store: RuntimeStore, projectId = PROJECT) => readProjectState(store, projectId);

const failureOf = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (error: unknown) => error);

describe('§4 — every mutation is one IndexedDB transaction', () => {
  it('a commit that fails part-way leaves nothing behind', async () => {
    // A commit writes the manifest row, creates one document and removes another: three writes, one mutation. The fault lands
    // after the manifest write is staged, so a store that split the mutation would tear it; both stores are asserted.
    const { factory, store } = await storedFixture();
    const before = rawRows(factory);
    expect(before.documents).toHaveLength(2);

    factory.abortAfterWrites(1);
    await expect(commit(store, {
      manifest: withStorm().manifest,
      createDocuments: [{ id: STORM, body: 'Weather.' }],
      removeDocumentIds: [KEEPER],
    })).rejects.toThrow(/failed|abort/i);

    expect(rawRows(factory)).toEqual(before);

    // And the store still reads the project it had before the failed mutation.
    const reloaded = await reload(store);
    expect(reloaded.manifest.tree).toHaveLength(5);
    expect(getBody(reloaded, KEEPER)).toBe('He counted the ships.');
    expect(reloaded.documents.has(STORM)).toBe(false);
  });

  it('a commit that fails after one write of two also rolls the first back', async () => {
    // The case a hand-rolled "undo on error" gets wrong: a write has already been staged.
    const { factory, store } = await storedFixture();
    const before = rawRows(factory);

    factory.abortAfterWrites(1);
    await expect(commit(store, { manifest: withStorm(false).manifest, createDocuments: [{ id: STORM }] })).rejects.toThrow();

    expect(rawRows(factory)).toEqual(before);
  });

  it('a failed document write leaves the body and the revision exactly as they were', async () => {
    const { factory, store } = await storedFixture();
    await write(store, LANDING, 'The ferry was early.');

    const before = factory.rawRecords(DB, DOCUMENT_STORE);
    expect(before).toHaveLength(2);

    factory.abortAfterWrites(0);
    await expect(write(store, LANDING, 'The ferry was three hours early.')).rejects.toThrow();

    expect(factory.rawRecords(DB, DOCUMENT_STORE)).toEqual(before);
    const reloaded = await reload(store);
    expect(getBody(reloaded, LANDING)).toBe('The ferry was early.');
    expect(getRevision(reloaded, LANDING)).toBe(1);
  });
});

describe('§4 — every mutation bumps a per-document revision', () => {
  it('bumps by one per content write and reports the new revision', async () => {
    const { store } = await storedFixture();

    expect(getRevision(await reload(store), KEEPER)).toBe(0);
    expect(await write(store, KEEPER, 'He counted the ships twice.')).toEqual({ revision: 1, changed: true });
    expect(await write(store, KEEPER, 'He counted the ships twice, and then again.')).toEqual({ revision: 2, changed: true });
  });

  it('an identical write is not a mutation and does not burn a revision', async () => {
    // A bumped revision with unchanged content would make the agent's `expectedRevision` fail for no reason.
    const { store } = await storedFixture();

    expect(await write(store, KEEPER, 'He counted the ships.')).toEqual({ revision: 0, changed: false });
    expect(getRevision(await reload(store), KEEPER)).toBe(0);
  });

  it('survives a reload, because the counter is runtime state and not manifest state', async () => {
    // A revision captured before a reopen must not match a document that moved on.
    const { factory, store } = await storedFixture();
    await write(store, KEEPER, 'He counted the ships twice.');
    await write(store, KEEPER, 'Three times.');
    store.close();

    const reopened = await openTestStore(factory, DB);
    const reloaded = await reload(reopened);
    expect(getRevision(reloaded, KEEPER)).toBe(2);
    expect(getBody(reloaded, KEEPER)).toBe('Three times.');

    // And the stored revision is still enforced against that captured value.
    await expect(write(reopened, KEEPER, 'Four times.', 1)).rejects.toBeInstanceOf(RevisionConflictError);
  });
});

describe('§4/command-bus §6 — the revision guard is inside the write transaction', () => {
  it('rejects a stale expectedRevision and leaves the document untouched', async () => {
    const { store } = await storedFixture();
    await write(store, KEEPER, 'First edit.');

    await expect(write(store, KEEPER, 'The agent\'s version.', 0))
      .rejects.toMatchObject({ name: 'RevisionConflictError', expected: 0, actual: 1 });

    const reloaded = await reload(store);
    expect(getBody(reloaded, KEEPER)).toBe('First edit.');
    expect(getRevision(reloaded, KEEPER)).toBe(1);
  });

  it('accepts the current revision', async () => {
    const { store } = await storedFixture();

    expect(await write(store, KEEPER, 'A write with a correct guard.', 0)).toEqual({ revision: 1, changed: true });
  });

  /** Two connections to one database holding the fixture: two tabs. */
  async function twoTabs(): Promise<[RuntimeStore, RuntimeStore]> {
    const factory = new MemoryIndexedDb();
    const first = await openTestStore(factory, DB);
    const second = await openTestStore(factory, DB);
    await writeProjectState(first, fixtureProject(), { now: OPENED });
    return [first, second];
  }

  it('two connections writing at once both land — no lost update', async () => {
    // Unguarded writers: this says the binding serialises overlapping readwrite transactions, not where the guard lives.
    const [first, second] = await twoTabs();

    await Promise.all([write(first, KEEPER, 'Edited in tab one.'), write(second, KEEPER, 'Edited in tab two.')]);

    const reloaded = await reload(first);
    expect(getRevision(reloaded, KEEPER)).toBe(2);
    expect(['Edited in tab one.', 'Edited in tab two.']).toContain(getBody(reloaded, KEEPER));
  });

  it('two connections guarding the same revision — one lands, one is refused', async () => {
    // Says where the guard lives: only a check inside the write transaction refuses the second of two writers that both captured
    // revision 0. Mutation-checked: a pre-read guard leaves the test above green and fails this one.
    const [first, second] = await twoTabs();

    const results = await Promise.allSettled([
      write(first, KEEPER, 'Edited in tab one.', 0),
      write(second, KEEPER, 'Edited in tab two.', 0),
    ]);

    const refused = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(refused).toHaveLength(1);
    // `actual: 1` says why: the second writer read the row the first had already bumped.
    expect(refused[0]!.reason).toBeInstanceOf(RevisionConflictError);
    expect(refused[0]!.reason).toMatchObject({ expected: 0, actual: 1 });

    const reloaded = await reload(first);
    expect(getRevision(reloaded, KEEPER)).toBe(1);
    expect(['Edited in tab one.', 'Edited in tab two.']).toContain(getBody(reloaded, KEEPER));
  });

  it('refuses a write to a document that has no row', async () => {
    const { store } = await storedFixture();

    await expect(write(store, 'n_NOTAREALID', 'A document that does not exist.')).rejects.toBeInstanceOf(ProjectNotFoundError);
  });
});

describe('§4 — a structural commit creates documents; it never overwrites one', () => {
  /** The fixture stored, with the Landing written once so its row is at revision 1. */
  async function landingWritten() {
    const stored = await storedFixture();
    await write(stored.store, LANDING, 'The ferry was early, for once.');
    return stored;
  }

  it('refuses a createDocuments entry naming a document that already exists', async () => {
    // Overwriting would replace the body and restart the revision at 0; both halves of the damage are asserted.
    const { factory, store } = await landingWritten();
    const before = factory.rawRecords(DB, DOCUMENT_STORE);

    await expect(commit(store, { createDocuments: [{ id: LANDING, body: 'Something else entirely.' }] }))
      .rejects.toBeInstanceOf(DocumentExistsError);

    // Storage first, then the read path.
    expect(factory.rawRecords(DB, DOCUMENT_STORE)).toEqual(before);
    const reloaded = await reload(store);
    expect(getBody(reloaded, LANDING)).toBe('The ferry was early, for once.');
    expect(getRevision(reloaded, LANDING)).toBe(1);
  });

  it('names the document in the refusal, because ConstraintError names no id', async () => {
    // command-bus.md §6 needs to know *which* document collided before it can write a `CommandError` a user can act on.
    const { store } = await storedFixture();

    const refusal = await failureOf(commit(store, { createDocuments: [{ id: KEEPER, body: 'A different Keeper.' }] }));

    expect(refusal).toBeInstanceOf(DocumentExistsError);
    expect(refusal).toMatchObject({ docId: KEEPER, projectId: PROJECT });
    const error = refusal as DocumentExistsError;
    expect(error.message).toContain(KEEPER);
    // A caller switching on `name` must not meet the platform's spelling by accident.
    expect(error.name).not.toBe('ConstraintError');
  });

  it('a refused commit is atomic too — the manifest, the other creates and the removals all roll back', async () => {
    // The new document is staged *before* the refused one: stopping the loop instead of aborting would commit it.
    const { factory, store } = await storedFixture();
    const before = rawRows(factory);

    await expect(commit(store, {
      manifest: withStorm().manifest,
      createDocuments: [{ id: STORM, body: 'Weather.' }, { id: LANDING, body: 'The Landing, rewritten.' }],
      removeDocumentIds: [KEEPER],
    })).rejects.toBeInstanceOf(DocumentExistsError);

    expect(rawRows(factory)).toEqual(before);
    const reloaded = await reload(store);
    expect(getBody(reloaded, KEEPER)).toBe('He counted the ships.');
    expect(reloaded.documents.has(STORM)).toBe(false);
  });

  it('two entries in one commit for the same id are refused too', async () => {
    // The second id is in this transaction's own writes, not yet in the store. The test pins the outcome, not the mechanism.
    const { factory, store } = await storedFixture();
    const before = rawRows(factory);

    await expect(commit(store, {
      createDocuments: [{ id: STORM, body: 'The Storm.' }, { id: STORM, body: 'The Storm, again.' }],
    })).rejects.toBeInstanceOf(DocumentExistsError);

    // `storedAt` makes the project row a witness: a commit at `EDITED` would have moved it.
    expect(rawRows(factory)).toEqual(before);
    expect((before.projects[0] as { storedAt: string }).storedAt).not.toBe(EDITED.toISOString());
  });

  it('the counter is not poisoned — a later write still bumps from where it was', async () => {
    // A clobbered row would restart the counter, and this guarded write at revision 1 would be refused.
    const { store } = await landingWritten();

    await expect(commit(store, { createDocuments: [{ id: LANDING, body: 'Something else entirely.' }] }))
      .rejects.toBeInstanceOf(DocumentExistsError);

    await expect(write(store, LANDING, 'The ferry was early twice.', 1)).resolves.toMatchObject({ revision: 2, changed: true });
  });

  it('still creates the documents that are new, and still removes the ones that left the tree', async () => {
    // The over-correction: a guard that refused everything would pass every other assertion in this block.
    const { store } = await storedFixture();

    await commit(store, { manifest: withStorm().manifest, createDocuments: [{ id: STORM, body: 'Weather.' }], removeDocumentIds: [KEEPER] });

    const reloaded = await reload(store);
    expect(getBody(reloaded, STORM)).toBe('Weather.');
    // A created row starts at 0, and only `writeDocumentBody` moves it.
    expect(getRevision(reloaded, STORM)).toBe(0);
    expect(reloaded.documents.has(KEEPER)).toBe(false);
  });

  it('the same document id in another project is not a collision', async () => {
    // Documents are keyed `[projectId, id]`, so the refusal is per project. The second project starts empty, so the create below
    // is the first write of that id in it while the first project already holds it.
    const { store } = await storedFixture();
    const second = projectWith({ title: 'Second', now: OPENED, projectId: SECOND });
    await writeProjectState(store, second, { now: OPENED });

    addDocument(second, { parentId: 'manuscript', title: 'The Keeper', body: 'Only the second project.', now: EDITED, id: KEEPER });

    await expect(commitProject(store, {
      projectId: SECOND,
      manifest: second.manifest,
      createDocuments: [{ id: KEEPER, body: 'Only the second project.' }],
      now: EDITED,
    })).resolves.toBeUndefined();

    expect(getBody(await reload(store, SECOND), KEEPER)).toBe('Only the second project.');
    expect(getBody(await reload(store), KEEPER)).toBe('He counted the ships.');
  });

  it('writeProjectState still overwrites — the wholesale-replace path is not this rule', async () => {
    // Import and export hand over a whole state that *is* the truth about what exists, so overwriting a row is their job.
    const { store } = await landingWritten();

    const reimported = fixtureProject();
    reimported.documents.set(LANDING, { id: LANDING, body: 'Replaced wholesale.', revision: 4 });
    await writeProjectState(store, reimported, { now: EDITED });

    const reloaded = await reload(store);
    expect(getBody(reloaded, LANDING)).toBe('Replaced wholesale.');
    // The state is the authority, and it carried 4: an artifact has no revision of its own, which is why an import may set one.
    expect(getRevision(reloaded, LANDING)).toBe(4);
  });
});

describe('§8 — lossless round-trip to the artifact, with the runtime store in the loop', () => {
  it('artifact → runtime store → artifact is byte-identical', async () => {
    // §8: "open artifact → mutate → export → diff against in-memory project state = empty".
    const source = new MemoryArtifactFs();
    await writeProject(source, fixtureProject(), { now: OPENED });

    const { store } = await freshStore();
    const ingested = await readProject(source);
    await writeProjectState(store, ingested.state, { now: OPENED });

    const target = new MemoryArtifactFs();
    await writeProject(target, await reload(store, ingested.state.manifest.project.id), { now: OPENED });

    expect(target.snapshot()).toEqual(source.snapshot());
  });

  it('round-trips twice with a reorg in between, and the docs are identical', async () => {
    // §8: "round-trip twice with a reorg in between = identical docs content". §1's opaque-id filenames mean a reparent never
    // touches the files, and a store that re-derived names from structure would break that.
    const first = new MemoryArtifactFs();
    await writeProject(first, fixtureProject(), { now: OPENED });

    const { store } = await freshStore();
    const state = (await readProject(first)).state;
    await writeProjectState(store, state, { now: OPENED });

    // Reorg: the Landing moves under a new folder, and the Keeper is renamed and rewritten.
    const reorged = await reload(store, state.manifest.project.id);
    addFolder(reorged, { parentId: 'root', title: 'Part Two', now: EDITED, id: 'n_9PART2F01D' });
    moveNode(reorged, LANDING, { parentId: 'n_9PART2F01D', order: 10 });
    const keeper = nodeById(reorged, KEEPER);
    if (keeper) keeper.title = 'The Keeper of the Light';
    setBody(reorged, KEEPER, 'He counted the ships, and then the lights.');

    const second = new MemoryArtifactFs();
    await writeProject(second, reorged, { now: EDITED });
    await writeProjectState(store, reorged, { now: EDITED });

    const third = new MemoryArtifactFs();
    await writeProject(third, await reload(store, reorged.manifest.project.id), { now: EDITED });

    expect(third.snapshot()).toEqual(second.snapshot());
    // … and the reorg travelled through the store rather than being flattened on the way in.
    const finalState = (await readProject(third)).state;
    expect(nodeById(finalState, LANDING)?.parentId).toBe('n_9PART2F01D');
    expect(nodeById(finalState, KEEPER)?.title).toBe('The Keeper of the Light');
    expect(getBody(finalState, KEEPER)).toBe('He counted the ships, and then the lights.');
  });

  it('a document removed from the tree loses its row, and says which', async () => {
    // Keeping the row would resurrect a deleted document on the next export.
    const { store } = await storedFixture();

    const next = await reload(store);
    next.manifest.tree = next.manifest.tree.filter((n) => n.id !== KEEPER);
    next.documents.delete(KEEPER);

    const result = await writeProjectState(store, next, { now: EDITED });
    expect(result.removedDocumentIds).toEqual([KEEPER]);

    const reloaded = await reload(store);
    expect(reloaded.documents.has(KEEPER)).toBe(false);
    expect(getBody(reloaded, LANDING)).toBe('The ferry was late, as always.');
  });
});

/** Every property of `target` but `name`, bound to it; `name` answers `replacement`. */
function proxyReplacing<T extends object>(target: T, name: PropertyKey, replacement: unknown): T {
  return new Proxy(target, {
    get(inner, property) {
      if (property === name) return replacement;
      const value: unknown = Reflect.get(inner, property, inner);
      return typeof value === 'function' ? value.bind(inner) : value;
    },
  });
}

/**
 * A store whose transaction aborts as the first `get` on it succeeds, so the callback the store runs on that success finds the
 * transaction already aborted, as a failure elsewhere in a browser's transaction can leave it. Everything else passes through.
 */
function abortingAfterFirstSuccess(store: RuntimeStore): RuntimeStore {
  const realDb = store.db;
  const transaction = (names: string | string[], mode?: IDBTransactionMode): IDBTransaction => {
    const tx = realDb.transaction(names, mode);
    const objectStoreOf = tx.objectStore.bind(tx);
    tx.objectStore = (name: string): IDBObjectStore => {
      const real = objectStoreOf(name);
      return proxyReplacing(real, 'get', (...args: unknown[]): IDBRequest => {
        const request = (real.get as (...rest: unknown[]) => IDBRequest).apply(real, args);
        let handler: ((this: IDBRequest, event: Event) => unknown) | null = null;
        Object.defineProperty(request, 'onsuccess', {
          configurable: true,
          get: () => handler,
          set: (next: ((this: IDBRequest, event: Event) => unknown) | null) => {
            handler = function (this: IDBRequest, event: Event): unknown {
              tx.abort();
              return next?.call(this, event);
            };
          },
        });
        return request;
      });
    };
    return tx;
  };
  return { ...store, db: proxyReplacing(realDb, 'transaction', transaction) } as RuntimeStore;
}

describe('§4 — a request whose transaction is aborted underneath it', () => {
  it('a read whose transaction is aborted under its callback rejects through the abort, and throws nothing out of the event loop', async () => {
    // A browser reports the callback's next request as an uncaught exception, and the binding records any that escapes, so the
    // outcome is two things: the promise rejects through the abort, and nothing escaped the guard.
    const { factory, store } = await storedFixture();

    await expect(reload(abortingAfterFirstSuccess(store))).rejects.toThrow('the transaction was aborted');
    expect(factory.handlerErrors(), 'a callback let an exception escape the guard').toEqual([]);

    // The store is not left unusable: the next read, on a transaction nothing aborted, returns the project.
    expect(getBody(await reload(store), LANDING)).toBe('The ferry was late, as always.');
  });

  it('a commit whose callback throws rejects with that error, and writes nothing from the refused commit', async () => {
    // A manifest a structured clone cannot copy: the put inside the commit's callback throws, as a browser's would.
    const { factory, store, state } = await storedFixture();
    const unclonable = {
      ...state.manifest,
      project: { ...state.manifest.project, name: 'Renamed By The Refused Commit' },
      unclonable: () => 'a function is not data',
    } as unknown as typeof state.manifest;

    const failure = await failureOf(commit(store, { manifest: unclonable }));
    expect((failure as { name?: string } | undefined)?.name).toBe('DataCloneError');
    expect(factory.handlerErrors(), 'a callback let an exception escape the guard').toEqual([]);

    expect((await reload(store)).manifest.project.name).toBe(state.manifest.project.name);
  });

  it('a refusal names its own cause, not the abort that the refusal caused (the first cause is the one reported)', async () => {
    // The first document collides and aborts the transaction, which cuts the second document's request short.
    const { store } = await storedFixture();

    await expect(commit(store, {
      createDocuments: [{ id: LANDING, body: 'Taken.' }, { id: 'n_NEWNEWNEW0', body: 'New.' }],
    })).rejects.toBeInstanceOf(DocumentExistsError);
    expect(nodeById(await reload(store), 'n_NEWNEWNEW0')).toBeUndefined();
  });
});

// The fake binding turns an exception out of a handler into an abort of its own, so the tests above cannot tell a guarded callback
// from a bare one. These can: each fails if the guard or the echo rule is removed or inverted.
describe('the request guard and the abort echo', () => {
  it('a callback that throws is reported through fail, and nothing escapes it', () => {
    const boom = new Error('boom');
    const fail = vi.fn();
    expect(() =>
      guarded(fail, () => {
        throw boom;
      })(),
    ).not.toThrow();
    expect(fail).toHaveBeenCalledTimes(1);
    expect(fail).toHaveBeenCalledWith(boom);
  });

  it('a callback that does not throw runs once, and fail is not called', () => {
    let ran = 0;
    const fail = vi.fn();
    guarded(fail, () => {
      ran += 1;
    })();
    expect(ran).toBe(1);
    expect(fail).not.toHaveBeenCalled();
  });

  it('names the errors that say a transaction has ended, and no other error', () => {
    for (const name of ['TransactionInactiveError', 'InvalidStateError', 'AbortError']) {
      expect(isAbortEcho(Object.assign(new Error('x'), { name })), name).toBe(true);
    }
    for (const name of ['DataCloneError', 'ConstraintError', 'QuotaExceededError']) {
      expect(isAbortEcho(Object.assign(new Error('x'), { name })), name).toBe(false);
    }
    expect(isAbortEcho(new DocumentExistsError('p', 'n'))).toBe(false);
    expect(isAbortEcho(undefined)).toBe(false);
  });
});

describe('the decline a load recorded survives the store round-trip', () => {
  const STRAY = 'codex/c_VANSHED002.md';
  const BROKEN = 'Elena keeps the light.\n';

  /** An artifact with a `codex/` file whose front matter does not parse, loaded and written to a fresh store. */
  async function storedWithStrayFile() {
    const source = new MemoryArtifactFs();
    await writeProject(source, fixtureProject(), { now: OPENED });
    source.putFile(STRAY, BROKEN);
    const { store } = await freshStore();
    const loaded = await readProject(source, { now: OPENED });
    await writeProjectState(store, loaded.state, { now: OPENED });
    return { source, store, state: loaded.state, projectId: loaded.state.manifest.project.id };
  }

  it('a state read back out of the store still declines the file, so saving over the project keeps it', async () => {
    // Written back to the folder the load came from, which is the case that loses data: the prune runs against files on disk.
    const { source, store, projectId } = await storedWithStrayFile();
    const fromStore = await reload(store, projectId);

    expect([...fromStore.declinedCodexFiles]).toEqual(['c_VANSHED002.md']);

    const report = await writeProject(source, fromStore, { now: EDITED });

    expect(report.pruned).toEqual([]);
    expect(await source.read(STRAY)).toBe(BROKEN);
  });

  it('a structural commit does not clear it — the record belongs to the load, not the commit', async () => {
    // A blind `put` would drop the field here, and the *next* export would prune the file.
    const { store, state, projectId } = await storedWithStrayFile();

    await commitProject(store, { projectId, manifest: state.manifest, now: EDITED });

    expect([...(await reload(store, projectId)).declinedCodexFiles]).toEqual(['c_VANSHED002.md']);
  });

  it('the text of a declined file survives the store, so an export from a rehydrated state carries it', async () => {
    // The sets alone say which file to keep, not what it held.
    const { store, projectId } = await storedWithStrayFile();

    const fromStore = await reload(store, projectId);
    expect(fromStore.declinedText.get(STRAY)).toBe(BROKEN);

    const imported = await importProjectZip((await exportProjectZip(fromStore, { now: EDITED })).bytes);
    expect(await imported.fs.read(STRAY)).toBe(BROKEN);
  });

  it('a row written before the field existed declines nothing rather than everything', async () => {
    // Absent means "this row's load read every file", not "prune anything".
    const { store } = await freshStore();

    await commitProject(store, { projectId: PROJECT, manifest: fixtureProject().manifest });

    expect([...(await reload(store)).declinedCodexFiles]).toEqual([]);
  });
});

describe('project bookkeeping', () => {
  it('lists, deletes and reports a missing project honestly', async () => {
    const { store } = await storedFixture();
    const b = fixtureProject();
    b.manifest.project.id = SECOND;
    b.manifest.project.name = 'Second';
    await writeProjectState(store, b, { now: OPENED });

    expect(await listProjectIds(store)).toEqual([SECOND, PROJECT]);

    expect(await deleteProject(store, SECOND)).toBe(true);
    expect(await listProjectIds(store)).toEqual([PROJECT]);
    // Deleting what is not there is a no-op that says so, rather than throwing.
    expect(await deleteProject(store, SECOND)).toBe(false);

    await expect(reload(store)).resolves.toBeTruthy();
    await expect(reload(store, 'p_MISSING0000')).rejects.toBeInstanceOf(ProjectNotFoundError);
  });

  it('keeps two projects in one store apart', async () => {
    // The same document id in two projects must not collide.
    const { store } = await storedFixture();
    const b = fixtureProject();
    b.manifest.project.id = SECOND;
    await writeProjectState(store, b, { now: OPENED });
    await write(store, KEEPER, 'Only in the first project.');

    const first = await reload(store);
    const second = await reload(store, SECOND);
    expect(getBody(first, KEEPER)).toBe('Only in the first project.');
    expect(getBody(second, KEEPER)).toBe('He counted the ships.');
    expect(getRevision(first, KEEPER)).toBe(1);
    expect(getRevision(second, KEEPER)).toBe(0);
  });
});
