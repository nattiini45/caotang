/** `source.retext` end to end (sources-and-evidence.md §5.4). */

import { describe, expect, it, vi } from 'vitest';
import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  executeAsync,
  type BusContext,
  type Command,
  type UndoStore,
} from '@caotang/bus';
import { serializeReadingProjection, type ReadingProjection, type SourceAnchor } from '@caotang/sources';
import { sha256Hex } from '@caotang/pictures';
import {
  createEmptyManifest,
  createProjectCommandRegistry,
  createProjectState,
  dropUnreachableSourceProjections,
  isSourceRetextProjectionPath,
  MemoryArtifactFs,
  reachableSourceProjectionPaths,
  undoGroupSourceProjections,
  UndoRetentionLedger,
  type ProjectSourcePort,
  type ProjectState,
  type SourceStaging,
  type StagedSource,
} from '../src/index.js';
import { createMemorySourceStaging } from '../src/source-staging.js';
import type * as SourceProjectionsModule from '../src/source-projections.js';

const lockSignals = vi.hoisted(() => ({ waiters: [] as Array<() => void> }));
vi.mock('../src/source-projections.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SourceProjectionsModule>();
  return {
    ...actual,
    async withSourceProjectionLock<T>(projectId: string, path: string, work: () => Promise<T> | T): Promise<T> {
      const pending = actual.withSourceProjectionLock(projectId, path, work);
      // The request is queued now: release any test waiting to know the command reached the lock.
      for (const release of lockSignals.waiters.splice(0)) release();
      return pending;
    },
  };
});

/** Resolves once the next projection-lock request has queued. */
function lockQueued(): Promise<void> {
  return new Promise((resolve) => {
    lockSignals.waiters.push(resolve);
  });
}

const NOW = new Date('2026-12-07T10:00:00.000Z');
const clock = { now: () => NOW.getTime() };
const PDF = new TextEncoder().encode('%PDF-1.7\nfixture\n');
const encoder = new TextEncoder();

function projection(lines: readonly string[] = ['A plain sentence.', 'Another line.']): ReadingProjection {
  return { version: 1, extractor: 'test-1', pages: [{ width: 1, height: 1, lines }] };
}

function staged(bytes: Uint8Array = PDF, extraction: ReadingProjection = projection(), scan = false): StagedSource {
  return { bytes, kind: 'pdf', extraction: { projection: extraction, metadata: {}, scan } };
}

interface Harness {
  readonly state: ProjectState;
  readonly bus: BusContext<ProjectState>;
  readonly registry: ReturnType<typeof createProjectCommandRegistry>;
  readonly undo: UndoStore;
  readonly fs: MemoryArtifactFs;
  readonly staging: SourceStaging;
  readonly ledger: UndoRetentionLedger;
}

function harness(fileSystem?: MemoryArtifactFs): Harness {
  const state = createProjectState(createEmptyManifest('Research notes', NOW));
  const staging = createMemorySourceStaging(state.manifest.project.id);
  const port: ProjectSourcePort = { staging, fs: fileSystem ?? new MemoryArtifactFs(), randomBytes: deterministicBytes() };
  const ledger = new UndoRetentionLedger();
  const registry = createProjectCommandRegistry({ clock, sources: port, undoRetention: ledger });
  const undo = createUndoStore({ dispatch: (command) => execute(command, handle.bus, registry) });
  const handle: { bus: BusContext<ProjectState> } = {
    bus: { state, view: createViewState(), read: () => state, undo, log: createActivityLog(), idempotency: createIdempotencyCache(), notify: () => undefined },
  };
  return { state, bus: handle.bus, registry, undo, fs: port.fs as MemoryArtifactFs, staging, ledger };
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function deterministicBytes(): (n: number) => Uint8Array {
  let seed = 12_345;
  return (n) => {
    const bytes = new Uint8Array(n);
    for (let index = 0; index < n; index += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      bytes[index] = seed >>> 24;
    }
    return bytes;
  };
}

let ordinal = 0;
function command(name: string, params: Record<string, unknown>): Command {
  ordinal += 1;
  return { id: `cmd_RETEXT${String(ordinal).padStart(4, '0')}`, name: name as Command['name'], params, issuedBy: 'user', createdAt: 1_000 };
}

async function run(h: Harness, name: string, params: Record<string, unknown>) {
  const result = await executeAsync(command(name, params), h.bus, h.registry);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.message);
  return result.value.result as Record<string, unknown>;
}

async function fail(h: Harness, name: string, params: Record<string, unknown>) {
  const result = await executeAsync(command(name, params), h.bus, h.registry);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected a refusal');
  return result.error;
}

function undoLast(h: Harness): void {
  const last = h.undo.groups().at(-1);
  if (last === undefined) throw new Error('nothing to undo');
  const result = h.undo.undo(last.id);
  expect(result.ok).toBe(true);
}

function anchor(exact: string, from: number, sha: string, textSha: string): SourceAnchor {
  return { address: { page: 0 }, from, to: from + exact.length, exact, prefix: '', suffix: '', sourceSha: sha, textSha };
}

interface Fixture {
  readonly h: Harness;
  readonly sourceId: string;
  readonly sourceSha: string;
  readonly projectionSha: string;
}

async function shelf(withAnnotation = false): Promise<Fixture> {
  const h = harness();
  const imported = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'paper.pdf' });
  const sourceId = imported['sourceId'] as string;
  const sourceSha = await sha256Hex(PDF);
  const projectionSha = await sha256Hex(encoder.encode(serializeReadingProjection(projection())));
  if (withAnnotation) {
    await run(h, 'source.annotate', { ops: [{ action: 'create', sourceId, kind: 'highlight', anchor: anchor('Another line.', 18, sourceSha, projectionSha) }] });
  }
  return { h, sourceId, sourceSha, projectionSha };
}

describe('source.retext', () => {
  it('writes the new projection as a new immutable artifact and repoints the record', async () => {
    const { h, sourceId } = await shelf();
    const updated = projection(['A plain sentence!', 'Another line.']);
    const result = await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, { ...updated, extractor: 'test-2' })) });
    expect(result).toMatchObject({ sourceId });
    const source = h.state.sources?.sources[0];
    const text = serializeReadingProjection({ ...updated, extractor: 'test-2' });
    const sha = await sha256Hex(encoder.encode(text));
    expect(source?.text).toMatchObject({ extractor: 'test-2', sha256: sha, artifact: `sources/${sourceId}.text.${sha}.json` });
    expect(await h.fs.read(`sources/${sourceId}.text.${sha}.json`)).toBe(text);
    // The first extraction's artifact is immutable evidence and stays byte-exact.
    expect(await h.fs.read(`sources/${sourceId}.text.json`)).toBe(serializeReadingProjection(projection()));
  });

  it('writes an activity row that says what changed', async () => {
    const { h, sourceId } = await shelf(true);
    const moved = { version: 1 as const, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['A plain sentence! And more.', 'Another line.'] }] };
    await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, moved)) });
    const rows = h.bus.log.entries();
    const row = rows.find((entry) => entry.command === 'source.retext');
    expect(row?.summary).toContain('re-extracted');
    expect(row?.summary).toContain('1 annotation re-verified against the new text');
  });

  it('rewrites a moved anchor into the new coordinates and updates every anchor hash', async () => {
    const { h, sourceId, sourceSha } = await shelf(true);
    const moved = { version: 1 as const, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['A plain sentence! And more.', 'Another line.'] }] };
    await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, moved)) });
    const annotation = h.state.sources?.annotations[0];
    const newSha = await sha256Hex(encoder.encode(serializeReadingProjection(moved)));
    expect(annotation?.anchor.from).toBe(28);
    expect(annotation?.anchor.exact).toBe('Another line.');
    expect(annotation?.anchor.textSha).toBe(newSha);
    expect(annotation?.anchor.sourceSha).toBe(sourceSha);
  });

  it('keeps a drifted quote’s old range unchanged', async () => {
    const { h, sourceId, projectionSha } = await shelf(true);
    const shorter = { version: 1 as const, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['Nothing alike.'] }] };
    await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, shorter)) });
    const annotation = h.state.sources?.annotations[0];
    expect(annotation?.anchor.from).toBe(18);
    expect(annotation?.anchor.textSha).toBe(projectionSha);
  });

  it('restores the record and the anchors exactly on undo, leaving both artifacts on disk', async () => {
    const { h, sourceId, projectionSha } = await shelf(true);
    const before = JSON.parse(JSON.stringify(h.state.sources)) as unknown;
    const moved = { version: 1 as const, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['A plain sentence! And more.', 'Another line.'] }] };
    await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, moved)) });
    const newSha = await sha256Hex(encoder.encode(serializeReadingProjection(moved)));
    undoLast(h);
    expect(JSON.parse(JSON.stringify(h.state.sources))).toEqual(before);
    expect(h.state.sources?.annotations[0]?.anchor.textSha).toBe(projectionSha);
    expect(await h.fs.exists(`sources/${sourceId}.text.${newSha}.json`)).toBe(true);
    expect(await h.fs.exists(`sources/${sourceId}.text.json`)).toBe(true);
  });

  it('notes the new projection in the undo ledger before it writes the file', async () => {
    const seen: Array<{ readonly path: string; readonly retained: boolean }> = [];
    const holder: { h?: Harness } = {};
    class ProbeFs extends MemoryArtifactFs {
      override async writeAtomic(path: string, contents: string): Promise<void> {
        if (isSourceRetextProjectionPath(path) && holder.h !== undefined) {
          const h = holder.h;
          // The retext's undo group is not registered yet: a sweep listing the file now must already see it retained.
          const reach = reachableSourceProjectionPaths(h.state.sources, undoGroupSourceProjections(h.undo.groups(), h.ledger, h.undo.registeredCommandIds()));
          seen.push({ path, retained: reach.has(path) });
        }
        await super.writeAtomic(path, contents);
      }
    }
    const h = harness(new ProbeFs());
    holder.h = h;
    const imported = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'paper.pdf' });
    const sourceId = imported['sourceId'] as string;
    const updated = { version: 1 as const, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['Rewritten.'] }] };
    await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, updated)) });
    expect(seen).toEqual([{ path: expect.stringContaining(`sources/${sourceId}.text.`), retained: true }]);
  });

  it('clears the temporary note when a cancellation lands during the write, so a sweep drops the unpublished file', async () => {
    const holder: { h?: Harness; stagingId?: string } = {};
    class CancellingFs extends MemoryArtifactFs {
      override async writeAtomic(path: string, contents: string): Promise<void> {
        await super.writeAtomic(path, contents);
        if (isSourceRetextProjectionPath(path) && holder.h !== undefined && holder.stagingId !== undefined) {
          holder.h.staging.cancel([holder.stagingId]);
        }
      }
    }
    const h = harness(new CancellingFs());
    holder.h = h;
    const imported = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'paper.pdf' });
    const sourceId = imported['sourceId'] as string;
    const stagingId = h.staging.stage(staged(PDF, { version: 1, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['Rewritten.'] }] }));
    holder.stagingId = stagingId;
    const result = await executeAsync(command('source.retext', { sourceId, stagingId }), h.bus, h.registry);
    expect(result.ok).toBe(false);
    // Nothing was published: the shelf keeps its first projection and no undo group holds the new file.
    expect(h.state.sources?.sources[0]?.text?.artifact).toBeUndefined();
    const removed = await dropUnreachableSourceProjections(h.fs, () => ({
      shelf: h.state.sources,
      retained: undoGroupSourceProjections(h.undo.groups(), h.ledger, h.undo.registeredCommandIds()),
      revision: h.ledger.revision,
      preserved: [],
      complete: true,
    }));
    expect(removed).toHaveLength(1);
    expect(removed[0]).toContain(`sources/${sourceId}.text.`);
    expect(await h.fs.exists(removed[0]!)).toBe(false);
  });

  it('clears the temporary note when the write itself fails', async () => {
    class FailingFs extends MemoryArtifactFs {
      override async writeAtomic(path: string, contents: string): Promise<void> {
        if (isSourceRetextProjectionPath(path)) throw new Error('disk full');
        await super.writeAtomic(path, contents);
      }
    }
    const h = harness(new FailingFs());
    const imported = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'paper.pdf' });
    const sourceId = imported['sourceId'] as string;
    const rewritten = { version: 1 as const, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['Rewritten.'] }] };
    const result = await executeAsync(command('source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, rewritten)) }), h.bus, h.registry);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('could not be written');
    // No temporary note is left behind: the shelf and open undo groups are the only roots.
    expect(undoGroupSourceProjections(h.undo.groups(), h.ledger, h.undo.registeredCommandIds())).toEqual([]);
  });

  it('holds the per-path lock across removal and re-extraction, so reusing an orphaned path never publishes a deleted file', async () => {
    const gate = deferred();
    const started = deferred();
    class PausingFs extends MemoryArtifactFs {
      override async remove(path: string): Promise<void> {
        if (isSourceRetextProjectionPath(path)) {
          started.resolve();
          await gate.promise;
        }
        await super.remove(path);
      }
    }
    const h = harness(new PausingFs());
    const fs = h.fs as PausingFs;
    const imported = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'paper.pdf' });
    const sourceId = imported['sourceId'] as string;
    const rewritten = { version: 1 as const, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['Rewritten.'] }] };
    const sha = await sha256Hex(encoder.encode(serializeReadingProjection(rewritten)));
    const artifact = `sources/${sourceId}.text.${sha}.json`;
    await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, rewritten)) });
    undoLast(h);
    // The undone re-extraction left its projection an orphan; a sweep starts removing it and pauses inside the removal.
    const sweeping = dropUnreachableSourceProjections(fs, () => ({
      shelf: h.state.sources,
      retained: undoGroupSourceProjections(h.undo.groups(), h.ledger, h.undo.registeredCommandIds()),
      revision: h.ledger.revision,
      preserved: [],
      complete: true,
    }), h.state.manifest.project.id);
    await started.promise;
    // The writer re-extracts the identical text while the removal waits for its gate: it reuses the same path.
    const queued = lockQueued();
    const retexting = executeAsync(command('source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, rewritten)) }), h.bus, h.registry);
    // The lock request is queued behind the paused removal: the per-path lock holds the re-extraction until the removal finishes.
    await queued;
    gate.resolve();
    const [, result] = await Promise.all([sweeping, retexting]);
    expect(result.ok).toBe(true);
    expect(h.state.sources?.sources[0]?.text?.artifact).toBe(artifact);
    expect(await fs.exists(artifact)).toBe(true);
  });

  it('rechecks cancellation after waiting for the projection lock and writes nothing', async () => {
    const gate = deferred();
    const started = deferred();
    class PausingFs extends MemoryArtifactFs {
      override async remove(path: string): Promise<void> {
        if (isSourceRetextProjectionPath(path)) {
          started.resolve();
          await gate.promise;
        }
        await super.remove(path);
      }
    }
    const h = harness(new PausingFs());
    const fs = h.fs as PausingFs;
    const imported = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'paper.pdf' });
    const sourceId = imported['sourceId'] as string;
    const rewritten = { version: 1 as const, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['Rewritten.'] }] };
    const sha = await sha256Hex(encoder.encode(serializeReadingProjection(rewritten)));
    const artifact = `sources/${sourceId}.text.${sha}.json`;
    await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, rewritten)) });
    undoLast(h);
    const sweeping = dropUnreachableSourceProjections(fs, () => ({
      shelf: h.state.sources,
      retained: undoGroupSourceProjections(h.undo.groups(), h.ledger, h.undo.registeredCommandIds()),
      revision: h.ledger.revision,
      preserved: [],
      complete: true,
    }), h.state.manifest.project.id);
    await started.promise;
    const stagingId = h.staging.stage(staged(PDF, rewritten));
    const queued = lockQueued();
    const retexting = executeAsync(command('source.retext', { sourceId, stagingId }), h.bus, h.registry);
    // The command has requested the lock and is queued behind the paused removal, past its pre-lock checks; the writer cancels now.
    await queued;
    h.staging.cancel([stagingId]);
    gate.resolve();
    const [, result] = await Promise.all([sweeping, retexting]);
    expect(result.ok).toBe(false);
    // Cancelled while queued: nothing is written after the lock is granted, and the shelf keeps its first projection.
    expect(h.state.sources?.sources[0]?.text?.artifact).toBeUndefined();
    expect(await fs.exists(artifact)).toBe(false);
  });

  it('keeps the projection an open undo step can still restore and stops keeping it once the step is undone', async () => {
    const { h, sourceId } = await shelf();
    const first = { version: 1 as const, extractor: 'test-2', pages: [{ width: 1, height: 1, lines: ['First re-extraction.'] }] };
    const firstSha = await sha256Hex(encoder.encode(serializeReadingProjection(first)));
    await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, first)) });
    const firstPath = `sources/${sourceId}.text.${firstSha}.json`;
    const second = { version: 1 as const, extractor: 'test-3', pages: [{ width: 1, height: 1, lines: ['Second re-extraction.'] }] };
    const secondSha = await sha256Hex(encoder.encode(serializeReadingProjection(second)));
    await run(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(PDF, second)) });
    const secondPath = `sources/${sourceId}.text.${secondSha}.json`;
    const reach = () => reachableSourceProjectionPaths(h.state.sources, undoGroupSourceProjections(h.undo.groups(), h.ledger, h.undo.registeredCommandIds()));
    // The live shelf names the second projection; the second re-extraction's undo capture still names the first.
    expect(reach().has(secondPath)).toBe(true);
    expect(reach().has(firstPath)).toBe(true);
    undoLast(h);
    expect(reach().has(firstPath)).toBe(true);
    expect(reach().has(secondPath)).toBe(false);
  });

  it('refuses a scan, which carries no projection to re-extract', async () => {
    const h = harness();
    const scanExtraction = { version: 1 as const, extractor: 'test-1' };
    const imported = await run(h, 'source.import', { stagingId: h.staging.stage({ bytes: PDF, kind: 'pdf' as const, extraction: { projection: scanExtraction, metadata: {}, scan: true } }), fileName: 'scan.pdf' });
    const error = await fail(h, 'source.retext', { sourceId: imported['sourceId'], stagingId: h.staging.stage(staged()) });
    expect(error.message).toContain('no reading projection');
  });

  it('refuses staged bytes that are not the source’s own file', async () => {
    const { h, sourceId } = await shelf();
    const other = new TextEncoder().encode('%PDF-1.7\nother\n');
    const error = await fail(h, 'source.retext', { sourceId, stagingId: h.staging.stage(staged(other)) });
    expect(error.message).toContain('not the bytes of this source');
  });

  it('refuses a staged re-extraction that found no text', async () => {
    const { h, sourceId } = await shelf();
    const scanExtraction = { version: 1 as const, extractor: 'test-2' };
    const error = await fail(h, 'source.retext', { sourceId, stagingId: h.staging.stage({ bytes: PDF, kind: 'pdf' as const, extraction: { projection: scanExtraction, metadata: {}, scan: true } }) });
    expect(error.message).toContain('found no text');
  });
});
