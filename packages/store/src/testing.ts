/**
 * `@caotang/store/testing` — the project fixtures, the store's test bus, the in-memory runtime store and the hand-moved
 * autosave clock that the suites otherwise build by hand.
 *
 * **No app module may import this file.** The app's chunking (apps/desktop/vite.config.ts) puts every store module it
 * imports into the startup `vendor-store` chunk, whose size tools/check-bundle-size.mjs caps; a file nothing in the app
 * imports is left out of the build.
 */

import { createTestBus, type TestBus, type TestBusOptions } from '@caotang/bus/testing';

import {
  MemoryIndexedDb,
  addDocument,
  addNode,
  createEmptyManifest,
  createProjectCommandRegistry,
  createProjectState,
  openRuntimeStore,
  type AddDocumentOptions,
  type AutosaveClock,
  type BackfillOptions,
  type CodexEntry,
  type ProjectCommandOptions,
  type ProjectState,
  type RuntimeStore,
  type VocabularyTerm,
} from './index.js';

/** The name and the clock most fixtures use. */
export const FIXTURE_TITLE = 'The Lighthouse Keeper';
export const FIXTURE_NOW = new Date('2026-10-01T00:00:00.000Z');

/**
 * One node of a fixture, added in list order. With no `type`, or `document` or `dialogue`, it is a document with a body
 * record (`addDocument`); any other type (`folder`, `shot`, `comic-page`, …) is added by `addNode` with no record, and only
 * its `title`, `kind`, `id` and `parentId` apply. `parentId` defaults to `manuscript`.
 */
export interface NodeSpec extends Omit<AddDocumentOptions, 'parentId' | 'now'> {
  readonly parentId?: string;
}

/** A codex entry with only the fields a fixture cares about; {@link codexEntry} fills the rest. */
export type CodexEntrySpec = Pick<CodexEntry, 'id' | 'name'> & Partial<CodexEntry>;

export interface ProjectSpec {
  /** Defaults to {@link FIXTURE_TITLE}. */
  readonly title?: string;
  /** The manifest's and every node's time. Defaults to {@link FIXTURE_NOW}. */
  readonly now?: Date;
  /** Pins `manifest.project.id`, which is otherwise random. */
  readonly projectId?: string;
  /** The identifier and language sources `createEmptyManifest` reads (`uuid`, `locale`). */
  readonly identity?: BackfillOptions;
  /** The label vocabulary; an empty manifest declares none, and `binder.setMeta` refuses an undeclared label. */
  readonly labels?: readonly VocabularyTerm[];
  readonly nodes?: readonly NodeSpec[];
  readonly codex?: readonly CodexEntrySpec[];
}

/** A codex entry: a manual character with no aliases, attachments or sources, unless `spec` says otherwise. */
export function codexEntry({ id, name, ...rest }: CodexEntrySpec): CodexEntry {
  return {
    id,
    name,
    aliases: [],
    type: 'character',
    description: '',
    includePolicy: 'detected',
    caseSensitive: false,
    exclude: [],
    attachments: [],
    keywords: [],
    origin: 'manual',
    sources: [],
    ...rest,
  };
}

/** A project state built from an empty manifest, its labels, its nodes in order and its codex entries. */
export function projectWith(spec: ProjectSpec = {}): ProjectState {
  const now = spec.now ?? FIXTURE_NOW;
  const manifest = createEmptyManifest(spec.title ?? FIXTURE_TITLE, now, spec.identity);
  if (spec.projectId !== undefined) manifest.project.id = spec.projectId;
  const state = createProjectState(manifest);
  if (spec.labels !== undefined) state.manifest.vocabulary.labels = [...spec.labels];
  for (const { parentId = 'manuscript', ...node } of spec.nodes ?? []) {
    if (node.type === undefined || node.type === 'document' || node.type === 'dialogue') addDocument(state, { ...node, parentId, now });
    else {
      const { title, type, kind, id } = node;
      addNode(state, { parentId, title, type, now, ...(kind === undefined ? {} : { kind }), ...(id === undefined ? {} : { id }) });
    }
  }
  if (spec.codex !== undefined) state.manifest.codex = spec.codex.map(codexEntry);
  return state;
}

export interface StoreHarnessOptions extends ProjectCommandOptions, Omit<TestBusOptions, 'read'> {
  /** Defaults to an empty {@link projectWith} project. */
  readonly state?: ProjectState;
}

/** The test bus over the store's own registry, reading the live state. */
export function storeHarness(options: StoreHarnessOptions = {}): TestBus<ProjectState> {
  const { state = projectWith(), view, permission, notify, createdAt, newGroupId, dispatchInverses, ...commands } = options;
  return createTestBus(createProjectCommandRegistry(commands), state, { view, permission, notify, createdAt, newGroupId, dispatchInverses });
}

const opened: RuntimeStore[] = [];

/** Hands a store opened some other way (an upgrade, a migration helper) to {@link closeOpenedStores}; returns it. */
export function trackStore(store: RuntimeStore): RuntimeStore {
  opened.push(store);
  return store;
}

/** A runtime store over `factory` (a fresh in-memory database by default), closed by {@link closeOpenedStores}. */
export async function openTestStore(factory: MemoryIndexedDb = new MemoryIndexedDb(), name = 'caotang-test'): Promise<RuntimeStore> {
  return trackStore(await openRuntimeStore(factory, name));
}

/** Closes every store {@link openTestStore} opened or {@link trackStore} was handed; call it from `afterEach`. */
export function closeOpenedStores(): void {
  for (const store of opened.splice(0)) store.close();
}

/**
 * Let the real timers run out — chiefly `MemoryIndexedDb`'s request delivery, which is not on the clock seam. Twelve
 * turns is comfortably more than the three a write needs (open the window, deliver, commit).
 */
export async function settle(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

/** An autosave clock the test moves by hand: a timer fires only inside {@link ManualClock.advance}. */
export class ManualClock implements AutosaveClock {
  private current = 0;
  private nextHandle = 1;
  private readonly timers = new Map<number, { at: number; run: () => void }>();

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.timers.set(handle, { at: this.current + delayMs, run: callback });
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  /** Timers still armed — a pending save with nothing scheduled is a bug. */
  get armed(): number {
    return this.timers.size;
  }

  /** Moves the time forward by `ms`, firing each due timer at its own time, earliest first, and settling after each. */
  async advance(ms: number): Promise<void> {
    const target = this.current + ms;
    for (;;) {
      let dueId: number | undefined;
      let dueAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && timer.at < dueAt) {
          dueId = id;
          dueAt = timer.at;
        }
      }
      if (dueId === undefined) break;
      const timer = this.timers.get(dueId);
      this.timers.delete(dueId);
      this.current = timer!.at;
      timer!.run();
      await settle();
    }
    this.current = target;
    await settle();
  }
}
