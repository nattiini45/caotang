/** The source shelf metadata save shared by the runtime store's wholesale write paths. Kept out of the startup module graph. */

import { loadSources, saveSources, type SourcesFileData } from '@caotang/sources';
import { runtimeSourceArtifactFs } from './runtime-source-artifact-fs.js';
import {
  ProjectNotFoundError,
  SOURCE_ARTIFACT_STORE,
  type RuntimeStore,
} from './runtime/store.js';

const SHELF_NAMES = ['sources.json', ...[1, 2, 3].map((n) => `sources.json.bak.${n}`)];
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export interface SourceShelfWritePlan {
  readonly writes: Readonly<Record<string, Uint8Array>>;
  readonly removals: readonly string[];
  readonly apply: (tx: IDBTransaction, projectId: string, done: () => void, fail: (error: unknown) => void) => void;
}

/** Compute the shelf save against a memory copy. The transaction that applies it rechecks every byte it read first. */
export async function plan(store: RuntimeStore, projectId: string, file: SourcesFileData): Promise<SourceShelfWritePlan> {
  const real = runtimeSourceArtifactFs(store, projectId);
  const files = new Map<string, Uint8Array>();
  const before: Record<string, Uint8Array | undefined> = {};
  for (const path of SHELF_NAMES) {
    try {
      before[path] = await real.exists(path) ? await real.readBytes(path) : undefined;
    } catch (error) {
      if (!(error instanceof ProjectNotFoundError)) throw error;
      before[path] = undefined;
    }
    if (before[path] !== undefined) files.set(path, before[path]);
  }
  const writes: Record<string, Uint8Array> = {};
  const removals = new Set<string>();
  const writeBytes = (path: string, bytes: Uint8Array) => {
    removals.delete(path);
    writes[path] = bytes;
    files.set(path, bytes);
  };
  const memory = {
    async read(path: string) {
      return decoder.decode(files.get(path));
    },
    async writeAtomic(path: string, contents: string) {
      writeBytes(path, encoder.encode(contents));
    },
    async listFiles() { return []; },
    async listDirs() { return []; },
    async exists(path: string) { return files.has(path); },
    async ensureDir() {},
    async remove(path: string) {
      delete writes[path];
      removals.add(path);
      files.delete(path);
    },
    async readBytes(path: string) {
      const bytes = files.get(path);
      if (bytes === undefined) throw new Error(path);
      return bytes;
    },
    async writeBytesAtomic(path: string, bytes: Uint8Array) {
      writeBytes(path, bytes);
    },
  };
  const load = await loadSources(memory, { readOnly: true });
  await saveSources(memory, load, file);
  const plan = { writes, removals: [...removals].sort() };
  return { ...plan, apply: applySourceShelfWritePlan.bind(undefined, plan) };
}

function applySourceShelfWritePlan(
  plan: Omit<SourceShelfWritePlan, 'apply'>,
  tx: IDBTransaction,
  projectId: string,
  done: () => void,
  fail: (error: unknown) => void,
): void {
  const artifacts = tx.objectStore(SOURCE_ARTIFACT_STORE);
  try {
    for (const path of plan.removals) artifacts.delete([projectId, path]);
    for (const [path, bytes] of Object.entries(plan.writes)) artifacts.put({ projectId, path, bytes });
    done();
  } catch (error) {
    fail(error);
  }
}
