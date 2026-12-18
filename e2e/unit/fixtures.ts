/**
 * What the model tests share: a project built through the store's own constructors so the shape is the one the app holds (ids fixed so
 * a test can name a node), the `test` with a runtime store and teardown, and the in-memory stand-ins for the app database, a scripted
 * provider and a session. Not a spec file: it is imported. It lives in e2e/unit because it imports app modules, which only this folder's
 * Lingui transform can load (playwright.config.ts).
 *
 *   manuscript
 *     Chapter 1 (folder, expanded by default)
 *       Scene A  (document, 4 words)
 *       Scene B  (document, 2 words)
 *       Scene C  (document)
 *       Deep     (folder, collapsed by default: it sits one level under a folder)
 *         Deep scene (document, 3 words)
 *     Chapter 2 (folder)
 *       Scene D  (document)
 *   research
 *     Note      (document)
 */

import { test as base } from '@playwright/test';

// The root package does not depend on the workspace packages, so the store is reached by its
// source path. The app's own modules resolve `@caotang/store` from apps/desktop; this is the
// same file, so the same module instance.
import {
  addDocument,
  addFolder,
  createEmptyManifest,
  createProjectState,
  MemoryIndexedDb,
  openRuntimeStore,
  type ProjectState,
  type RuntimeStore,
} from '../../packages/store/src/index.js';
import { createGateway, createKeyStore, createManualClock, createMemoryVaultPort, createProfileStore } from '../../packages/gateway/src/index.js';
import { createMockProvider, type MockScript } from '../../packages/gateway/src/mock/index.js';
import type { AppDb } from '../../apps/desktop/src/app/app-db.js';
import type { ProviderService } from '../../apps/desktop/src/app/providers.js';
import { ProjectSession } from '../../apps/desktop/src/app/session.js';

export { expect } from '@playwright/test';

// Node ids must be "n_" plus ten Crockford base32 characters (project-format §2), so the
// fixture ids are shaped like the generated ones: readable, and valid to the loader.
export const IDS = {
  chapterOne: 'n_CH100000AA',
  chapterTwo: 'n_CH200000AA',
  sceneA: 'n_SCA0000001',
  sceneB: 'n_SCB0000001',
  sceneC: 'n_SCC0000001',
  deep: 'n_DEEP000001',
  deepScene: 'n_DSC0000001',
  sceneD: 'n_SCD0000001',
  note: 'n_NTE0000001',
} as const;

const FIXTURE_NOW = new Date('2026-10-08T09:00:00Z');

/**
 * A project with nothing in it but its sections, in en-US. `state` goes to `createProjectState` as it is: `{ now }` stamps the derived
 * counts with that time instead of the clock's.
 */
export function emptyProject(title = 'Fixture Book', now = FIXTURE_NOW, state?: Parameters<typeof createProjectState>[1]): ProjectState {
  return createProjectState(createEmptyManifest(title, now, { locale: 'en-US' }), state);
}

export function project(): ProjectState {
  const state = emptyProject();
  const now = FIXTURE_NOW;
  addFolder(state, { parentId: 'manuscript', title: 'Chapter 1', id: IDS.chapterOne, now });
  addDocument(state, { parentId: IDS.chapterOne, title: 'Scene A', id: IDS.sceneA, body: 'Four little words here', now });
  addDocument(state, { parentId: IDS.chapterOne, title: 'Scene B', id: IDS.sceneB, body: 'Two words', now });
  addDocument(state, { parentId: IDS.chapterOne, title: 'Scene C', id: IDS.sceneC, now });
  addFolder(state, { parentId: IDS.chapterOne, title: 'Deep', id: IDS.deep, now });
  addDocument(state, { parentId: IDS.deep, title: 'Deep scene', id: IDS.deepScene, body: 'Three words, then', now });
  addFolder(state, { parentId: 'manuscript', title: 'Chapter 2', id: IDS.chapterTwo, now });
  addDocument(state, { parentId: IDS.chapterTwo, title: 'Scene D', id: IDS.sceneD, now });
  addDocument(state, { parentId: 'research', title: 'Note', id: IDS.note, now });
  return state;
}

/** Something a test opens and must close: a session, a store, a controller's owner. */
export interface Closable {
  close(): unknown;
}

/** The fixtures' `track`: closes what it is given when the test ends. */
export type Track = <T extends Closable>(value: T) => T;

/**
 * The model tests' `test`. `store` is a runtime store over an in-memory IndexedDB, new for each test (it is not closed: a session the
 * test leaves open may still be writing to it). `track(x)` returns `x` and closes it when the test ends, the last tracked first; a
 * close that fails fails the test once every other one has run. A session closes once however often it is asked (session-handle.ts),
 * so a test may still close a tracked one itself.
 */
export const test = base.extend<{ store: RuntimeStore; track: <T extends Closable>(value: T) => T }>({
  store: async ({ browserName: _browserName }, provide) => {
    await provide(await openRuntimeStore(new MemoryIndexedDb()));
  },
  track: async ({ browserName: _browserName }, provide) => {
    const tracked: Closable[] = [];
    await provide((value) => {
      tracked.push(value);
      return value;
    });
    let failure: { readonly error: unknown } | undefined;
    for (const value of tracked.reverse()) {
      try {
        await value.close();
      } catch (error) {
        failure ??= { error };
      }
    }
    if (failure !== undefined) throw failure.error;
  },
});

/** Narrows a tagged union to the member `kind` names, and fails the test with `message` when it is another. */
export function expectKind<T extends { kind: string }, K extends T['kind']>(value: T, kind: K, message?: string): asserts value is Extract<T, { kind: K }> {
  if (value.kind !== kind) throw new Error(message ?? `expected kind "${kind}", got "${value.kind}"`);
}

/**
 * The app database in memory, with its rows open to the test. Values are copied in and out, as IndexedDB's structured clone does, and
 * `list` answers in key order.
 */
export function memoryDb(): AppDb & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>();
  return {
    rows,
    async get<T>(key: string): Promise<T | undefined> {
      return rows.has(key) ? (structuredClone(rows.get(key)) as T) : undefined;
    },
    async put(key: string, value: unknown): Promise<void> {
      rows.set(key, structuredClone(value));
    },
    async list<T>(prefix: string) {
      return [...rows.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, value]) => ({ key, value: structuredClone(value) as T }));
    },
    async delete(key: string): Promise<void> {
      rows.delete(key);
    },
    close(): void {},
  };
}

/**
 * A provider service on a scripted mock profile, whose scripts answer every request and send nothing to the network. The controller
 * reads only the parts of the service it needs: its gateway, the active profile, the demo profile and the usage save.
 */
export async function scriptedProviders(scripts: readonly MockScript[]): Promise<ProviderService> {
  const keys = createKeyStore(createMemoryVaultPort());
  const profiles = createProfileStore({ keys });
  const profile = await profiles.create({ name: 'Scripted', kind: 'mock', isActive: true });
  const gateway = createGateway({ profiles, keys, clock: createManualClock(0), mock: createMockProvider({ scripts: [...scripts] }) });
  return { gateway, active: () => profile, demoProfile: async () => profile, persist: async () => undefined } as unknown as ProviderService;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once `predicate` holds, polling every 5 ms; fails with `label` after `ms`. */
export async function until(predicate: () => boolean, label: string, ms = 4000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(5);
  }
}

/** A session over `state` in `store`, with no shadow copy; `extra.retention` sets how many checkpoints it keeps, and for how long. */
export async function sessionOver(
  state: ProjectState,
  store: RuntimeStore,
  extra: { retention?: { checkpointCap: number; checkpointDays: number } } = {},
): Promise<ProjectSession> {
  return new ProjectSession({
    store,
    projectId: state.manifest.project.id,
    state,
    shadow: null,
    ...(extra.retention === undefined ? {} : { retention: extra.retention }),
  });
}

/** A session over `state` in a store of its own. */
export async function sessionFor(state: ProjectState = project()): Promise<ProjectSession> {
  return sessionOver(state, await openRuntimeStore(new MemoryIndexedDb()));
}
