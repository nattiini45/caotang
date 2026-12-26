/** The research record's metadata save shared by the runtime store's wholesale write paths. Kept out of the startup module graph. */

import { loadResearch, sameResearchFileData, saveResearch, type ResearchFileData } from '@caotang/sources';
import { runtimeSourceArtifactFs } from './runtime-source-artifact-fs.js';
import {
  ProjectNotFoundError,
  ProjectWriteConflictError,
  SOURCE_ARTIFACT_STORE,
  type RuntimeStore,
} from './runtime/store.js';

const RESEARCH_NAMES = ['research.json', ...[1, 2, 3].map((n) => `research.json.bak.${n}`)];
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export interface ResearchWritePlan {
  readonly before: Readonly<Record<string, Uint8Array | undefined>>;
  readonly writes: Readonly<Record<string, Uint8Array>>;
  readonly removals: readonly string[];
  readonly apply: (tx: IDBTransaction, projectId: string, done: () => void, fail: (error: unknown) => void) => void;
}

/** Compute the research record save against a memory copy. The transaction that applies it rechecks every byte it read first. */
export async function planResearch(store: RuntimeStore, projectId: string, file: ResearchFileData): Promise<ResearchWritePlan> {
  const real = runtimeSourceArtifactFs(store, projectId);
  const files = new Map<string, Uint8Array>();
  const before: Record<string, Uint8Array | undefined> = {};
  for (const path of RESEARCH_NAMES) {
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
  const load = await loadResearch(memory, { readOnly: true });
  // A wholesale write that did not change the record leaves its bytes alone, including a file this build may not save
  // (foreign or newer format); the first real change canonicalizes through saveResearch and refuses there when read-only.
  if (!sameResearchFileData(load.file, file)) await saveResearch(memory, load, file);
  for (const path of Object.keys(writes)) before[path] ??= undefined;
  const plan = { before, writes, removals: [...removals] };
  return { ...plan, apply: applyResearchWritePlan.bind(undefined, plan) };
}

function applyResearchWritePlan(
  plan: Omit<ResearchWritePlan, 'apply'>,
  tx: IDBTransaction,
  projectId: string,
  done: () => void,
  fail: (error: unknown) => void,
): void {
  const artifacts = tx.objectStore(SOURCE_ARTIFACT_STORE);
  const names = Object.keys(plan.before);
  const current: Record<string, Uint8Array | undefined> = {};
  let left = names.length;
  try {
    for (const path of names) {
      const request = artifacts.get([projectId, path]);
      request.onerror = () => fail(request.error);
      request.onsuccess = () => {
        current[path] = (request.result as { bytes?: Uint8Array } | undefined)?.bytes;
        if (--left !== 0) return;
        for (const name of names) {
          const wanted = plan.before[name];
          const actual = current[name];
          if (wanted === undefined ? actual !== undefined : actual === undefined || wanted.length !== actual.length || wanted.some((byte, index) => byte !== actual[index])) {
            fail(new ProjectWriteConflictError());
            return;
          }
        }
        for (const path of plan.removals) artifacts.delete([projectId, path]);
        for (const [path, bytes] of Object.entries(plan.writes)) artifacts.put({ projectId, path, bytes });
        done();
      };
    }
  } catch (error) {
    fail(error);
  }
}
