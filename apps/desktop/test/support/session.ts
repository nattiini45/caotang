/**
 * The app's storage, in memory: a runtime store, a project session over it, the app database (`AppDb`) and the 'Mock' provider
 * profile. Nothing here is written to a disk or reaches a provider.
 */
import { createKeyStore, createMemoryVaultPort, createProfileStore, type KeyStore, type ProfileStore, type ProfileView } from '@caotang/gateway';
import { MemoryIndexedDb, openRuntimeStore, writeProjectState, type ProjectState, type RuntimeStore } from '@caotang/store';

import type { AppDb, TaskConsentRow, TaskRunRow } from '../../src/app/app-db.js';
import { ProjectSession, type SessionOptions } from '../../src/app/session.js';

/** A runtime store over a fresh in-memory IndexedDB. */
export function memoryStore(): Promise<RuntimeStore> {
  return openRuntimeStore(new MemoryIndexedDb());
}

export interface OpenSessionOptions extends Partial<Omit<SessionOptions, 'state' | 'projectId'>> {
  /** Writes the state to the store before the session opens, as a project that was saved earlier. */
  readonly written?: boolean;
}

/** A session on `state` over `options.store` (default: a fresh memory store) with no shadow unless one is given. */
export async function openSession(state: ProjectState, options: OpenSessionOptions = {}): Promise<{ session: ProjectSession; store: RuntimeStore }> {
  const { written, store = await memoryStore(), shadow = null, ...rest } = options;
  if (written === true) await writeProjectState(store, state);
  const session = new ProjectSession({ ...rest, store, projectId: state.manifest.project.id, state, shadow });
  return { session, store };
}

/** An in-memory key store and profile store holding one active profile named 'Mock' of the mock kind. */
export async function mockProfile(): Promise<{ keys: KeyStore; profiles: ProfileStore; profile: ProfileView }> {
  const keys = createKeyStore(createMemoryVaultPort());
  const profiles = createProfileStore({ keys });
  const profile = await profiles.create({ name: 'Mock', kind: 'mock', isActive: true });
  return { keys, profiles, profile };
}

export interface MemoryDbOptions {
  /** The rows the database starts with. */
  readonly rows?: Iterable<readonly [string, unknown]>;
  /** Adds the recurring tasks' consent and run tables. */
  readonly taskTables?: boolean;
}

/** The app database in a map: every value is cloned on the way in and out, as IndexedDB does. `rows` is the map. */
export function memoryDb(options: MemoryDbOptions = {}): AppDb & { readonly rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>(options.rows);
  const db: AppDb & { readonly rows: Map<string, unknown> } = {
    rows,
    async get<T>(key: string) {
      return structuredClone(rows.get(key)) as T | undefined;
    },
    async put(key, value) {
      rows.set(key, structuredClone(value));
    },
    async list<T>(prefix: string) {
      return [...rows].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) as T }));
    },
    async delete(key) {
      rows.delete(key);
    },
    close() {},
  };
  if (options.taskTables !== true) return db;
  const consents = new Map<string, TaskConsentRow>();
  const runs = new Map<string, TaskRunRow>();
  return {
    ...db,
    taskConsents: {
      async list(projectId) { return [...consents.values()].filter((row) => row.projectId === projectId); },
      async put(row) { consents.set(row.key, structuredClone(row)); },
      async delete(keys) { for (const key of keys) consents.delete(key); },
    },
    taskRuns: {
      async list(projectId) { return [...runs.values()].filter((row) => row.projectId === projectId); },
      async put(row) { runs.set(row.key, structuredClone(row)); },
      async delete(keys) { for (const key of keys) runs.delete(key); },
    },
  };
}
