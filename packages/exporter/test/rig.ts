/**
 * The exporter wired as the desktop wires it, for the tests: one project, the exporter over an in-memory `exports/` folder, and the
 * store's command registry on a test bus. The exporter and every command read one clock, at the compile instant unless a test moves it.
 * The exporter is **not** awaited: a test that needs `exports/` listed says so.
 */

import { okValue, refusalOf } from '@caotang/bus/testing';
import { MemoryArtifactFs, type ExportRecipe, type ProjectState } from '@caotang/store';
import { storeHarness } from '@caotang/store/testing';

import { createExporter, type ByteArtifacts, type ExportCommandDigest, type ExporterOptions, type MediaRequest } from '../src/index.js';
import { COMPILED_AT, makeProject } from './fixture.js';
import { ASSETS, makeMediaProject } from './media-fixture.js';

export { okValue, refusalOf };

export interface ExporterRigOptions extends Partial<Omit<ExporterOptions, 'readState' | 'artifacts' | 'clock' | 'bytes'>> {
  /** The project. Absent is the prose fixture. */
  readonly state?: ProjectState;
  /** Gives the exporter a byte store, kept in the rig's `bytes` map, so the binary formats compile through the bus. Absent is none. */
  readonly bytes?: boolean;
}

export function exporterRig(options: ExporterRigOptions = {}) {
  const { state = makeProject(), bytes: withBytes = false, ...rest } = options;
  const fs = new MemoryArtifactFs();
  /** The clock the exporter and the bus read. Set it to make a later compile. */
  const time = { at: COMPILED_AT };
  const clock = { now: () => time.at };
  /** The byte binding's contents, when the rig has one. */
  const bytes = new Map<string, Uint8Array>();
  const binding: ByteArtifacts = {
    writeBytes: async (path, data) => void bytes.set(path, data),
    removeBytes: async (path) => void bytes.delete(path),
  };
  const exporter = createExporter({ readState: () => state, artifacts: fs, clock, ...(withBytes ? { bytes: binding } : {}), ...rest });
  const harness = storeHarness({ state, clock, exporter: exporter.commandPort(), createdAt: COMPILED_AT });
  return {
    state,
    fs,
    exporter,
    bytes,
    time,
    bus: harness.bus,
    undo: harness.undo,
    /** Dispatches a command as the writer's click does. */
    run: harness.send,
    /** Dispatches a command and gives back its outcome, throwing when it is refused. */
    runOk: (...args: Parameters<typeof harness.send>) => okValue(harness.send(...args)),
    /** Dispatches a compile and gives back the `exports/` path its digest names, throwing when it is refused. */
    compileTo: (...args: Parameters<typeof harness.send>) => outputOf(okValue(harness.send(...args))),
  };
}

/** A promise the test resolves by hand, so a job can be held open while the next one is queued. */
export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The `exports/` path a compile's digest names first. */
export function outputOf(outcome: { readonly result?: unknown }): string {
  return (outcome.result as ExportCommandDigest).output;
}

export type ExporterRig = ReturnType<typeof exporterRig>;

/** A rig over the media fixture under the byline the media tests read, with the fixture's pictures unless `pictures` is false. */
export function mediaRig(options: ExporterRigOptions & { readonly pictures?: boolean } = {}): ExporterRig {
  const { state = makeMediaProject(), pictures = true, ...rest } = options;
  return exporterRig({ state, metadata: () => ({ author: 'Ada Lovelace' }), ...(pictures ? { assets: () => ASSETS } : {}), ...rest });
}

/** A request for the media compile itself, below the exporter: the whole manuscript, no title page and no byline. */
export function mediaRequest(state: ProjectState, format: MediaRequest['format'], extra: Partial<MediaRequest> = {}): MediaRequest {
  return {
    state,
    format,
    includeRootIds: ['manuscript'],
    title: 'The Lighthouse Keeper',
    author: '',
    date: '2026-10-02',
    titlePage: false,
    base: 'Lighthouse',
    assets: new Map(),
    ...extra,
  };
}

/** A recipe as the manifest holds it: the exporter reads recipes from the state, and `recipe.save` is what writes them. */
export function holdRecipe(r: ProjectState | { readonly state: ProjectState }, recipe: ExportRecipe): void {
  const state = 'manifest' in r ? r : r.state;
  state.manifest.recipes = [...(state.manifest.recipes ?? []).filter((held) => held.name !== recipe.name), recipe];
}

/** The compile log's rows. */
export function logRows(fs: MemoryArtifactFs): Array<Record<string, unknown>> {
  return JSON.parse(fs.snapshot()['exports/compile-log.json'] ?? '[]') as Array<Record<string, unknown>>;
}
