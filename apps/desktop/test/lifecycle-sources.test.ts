import { afterEach, expect, it, vi } from 'vitest';
import { loadSources, type SourcesFileData } from '@caotang/sources';
import {
  createEmptyManifest,
  createProjectState,
  importProjectZip,
  MemoryArtifactFs,
  reachableSourceProjectionPaths,
  readSourceFile,
  runtimeSourceArtifactFs,
  writeProjectState,
  writeSourceFile,
  type SourceProjectionReach,
} from '@caotang/store';
import { closeOpenedStores, openTestStore } from '@caotang/store/testing';

import {
  copyStoredSourceFiles,
  preflightStoredSourceFiles,
  presentStoredSourceFiles,
  readSourceBundleParts,
  recheckStoredSourceFiles,
  sweepFolderSourceProjections,
  sweepStoredSourceProjections,
} from '../src/app/lifecycle-sources.js';
import { exportBundle } from '../src/app/project-bundle.js';
import { openSession } from './support/session.js';

const sourcePdf = vi.hoisted(() => ({ count: 0 }));
vi.mock('../src/source-pdf/host.js', () => ({
  SourcePdfHost: class {
    async extract(): Promise<unknown> {
      sourcePdf.count += 1;
      const n = sourcePdf.count;
      return {
        projection: { version: 1, extractor: `e${n}`, pages: [{ width: 100, height: 100, lines: [`Passage ${n}.`] }] },
        metadata: { title: 'A paper' },
        scan: false,
      };
    }
    dispose(): void {}
  },
}));

const SOURCE = 'sources/s_0123456789.pdf';
const PROJECTION = 'sources/s_0123456789.text.json';
const ID = 's_0123456789';
const CURRENT = `sources/${ID}.text.${'a'.repeat(64)}.json`;
const OLD = `sources/${ID}.text.${'b'.repeat(64)}.json`;
const OTHER = `sources/${ID}.text.${'c'.repeat(64)}.json`;
const STAMP = '2026-12-07T00:00:00.000Z';

function shelf(): SourcesFileData {
  return {
    version: 1,
    sources: [{
      id: ID,
      kind: 'pdf',
      title: 'A paper',
      origin: { importedAt: STAMP, via: 'file' },
      file: SOURCE,
      text: { extractor: 'test-1', sha256: 'a'.repeat(64), extractedAt: STAMP, artifact: CURRENT },
      addedAt: STAMP,
      updatedAt: STAMP,
    }],
    annotations: [],
  };
}

afterEach(closeOpenedStores);

/** A sweep reader for one stable shelf with no retained capture. */
function still(current: SourcesFileData): () => SourceProjectionReach {
  return () => ({ shelf: current, retained: [], revision: 0, preserved: [], complete: true });
}

async function runtime() {
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', new Date('2026-12-07T00:00:00.000Z')));
  await writeProjectState(store, state);
  return { store, projectId: state.manifest.project.id };
}

it('copies stored source artifacts byte-exact and leaves shelf metadata to the shelf writer', async () => {
  const { store, projectId } = await runtime();
  const fs = new MemoryArtifactFs();
  const pdf = new Uint8Array([1, 2, 3]);
  const projection = new TextEncoder().encode('{"version":1}');
  await writeSourceFile(store, projectId, SOURCE, pdf);
  await writeSourceFile(store, projectId, PROJECTION, projection);
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode('{"version":1}'));
  const { missing, matched } = await preflightStoredSourceFiles(store, projectId, fs);
  expect([...missing].sort()).toEqual([PROJECTION, SOURCE].sort());
  expect(matched.size).toBe(0);
  expect(await fs.exists(SOURCE)).toBe(false);
  await copyStoredSourceFiles(store, projectId, fs, missing);
  expect(await fs.readBytes(SOURCE)).toEqual(pdf);
  expect(await fs.readBytes(PROJECTION)).toEqual(projection);
  expect(await fs.exists('sources.json')).toBe(false);
});

it('does not rewrite an artifact the folder already holds byte-exact', async () => {
  const { store, projectId } = await runtime();
  const bytes = new Uint8Array([1, 2, 3]);
  class CountingFs extends MemoryArtifactFs {
    writes = 0;
    override async writeBytesAtomic(path: string, next: Uint8Array): Promise<void> {
      this.writes += 1;
      await super.writeBytesAtomic(path, next);
    }
  }
  const fs = new CountingFs();
  await writeSourceFile(store, projectId, SOURCE, bytes);
  await fs.writeBytesAtomic(SOURCE, bytes);
  fs.writes = 0;
  const { missing, matched } = await preflightStoredSourceFiles(store, projectId, fs);
  expect(missing).toEqual([]);
  expect([...matched.keys()]).toEqual([SOURCE]);
  await copyStoredSourceFiles(store, projectId, fs, missing);
  expect(fs.writes).toBe(0);
});

it('sweeps an unreachable re-extraction projection from the runtime store and keeps a reachable one', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1, 2, 3]));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  const removed = await sweepStoredSourceProjections(store, projectId, still(shelf()));
  expect(removed).toEqual([OLD]);
  expect(await readSourceFile(store, projectId, OLD)).toBeUndefined();
  expect(await readSourceFile(store, projectId, CURRENT)).toEqual(bytes);
  expect(await readSourceFile(store, projectId, SOURCE)).toBeDefined();
});

it('carries only reachable re-extraction projections in a bundle split', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode('{"version":1,"sources":[],"annotations":[]}'));
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1, 2, 3]));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  const parts = await readSourceBundleParts(store, projectId, () => reachableSourceProjectionPaths(shelf()));
  expect(Object.keys(parts.sourceFiles).sort()).toEqual([CURRENT, SOURCE].sort());
  expect(parts.sourceFiles[OLD]).toBeUndefined();
});

it('sweeps an unreachable re-extraction projection from a folder and keeps a reachable one', async () => {
  const fs = new MemoryArtifactFs();
  await fs.writeAtomic(SOURCE, 'original');
  await fs.writeAtomic(CURRENT, '{}');
  await fs.writeAtomic(OLD, '{}');
  const removed = await sweepFolderSourceProjections(fs, still(shelf()));
  expect(removed).toEqual([OLD]);
  expect(await fs.exists(OLD)).toBe(false);
  expect(await fs.exists(CURRENT)).toBe(true);
  expect(await fs.exists(SOURCE)).toBe(true);
});

it('bundles the projection an undo keeps reachable after two re-extractions and drops the one it undoes away', async () => {
  const held = new Set<string>();
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', {
    locks: {
      request: (name: string, _options: unknown, callback: () => Promise<void>) => {
        if (held.has(name)) return Promise.reject(new Error('The lease is still held.'));
        held.add(name);
        return callback().finally(() => held.delete(name));
      },
    },
  });
  const state = createProjectState(createEmptyManifest('Research notes', new Date('2026-12-07T00:00:00.000Z')));
  const { session, store } = await openSession(state, { written: true });
  try {
    const pdf = new TextEncoder().encode('%PDF-1.7\nfixture\n');
    const imported = await session.importStagedSources([{ stagingId: await session.stageSourcePdf(pdf), fileName: 'paper.pdf' }]);
    expect(imported.ok).toBe(true);
    const sourceId = session.state.sources?.sources[0]?.id;
    expect(sourceId).toBeDefined();
    if (sourceId === undefined) return;
    const retext = async (): Promise<string> => {
      const result = await session.retextSource({ sourceId, stagingId: await session.stageSourcePdf(pdf) });
      expect(result.ok).toBe(true);
      const artifact = session.state.sources?.sources[0]?.text?.artifact;
      if (artifact === undefined) throw new Error('the re-extraction did not repoint the record');
      return artifact;
    };
    const first = await retext();
    const second = await retext();
    expect(second).not.toBe(first);
    const newest = session.undo.groups().at(-1);
    if (newest === undefined) throw new Error('no undo group for the second re-extraction');
    // Undo the second re-extraction: the shelf returns to the first projection, and the second is no longer reachable.
    expect((await session.undoGroup(newest.id)).kind).toBe('done');
    expect(session.state.sources?.sources[0]?.text?.artifact).toBe(first);
    const exported = await exportBundle(store, session);
    const bundle = await importProjectZip(exported.bytes);
    const carried = Object.keys(bundle.sourceFiles).sort();
    expect(carried).toContain(first);
    expect(carried).not.toContain(second);
    expect(await readSourceFile(store, session.projectId, first)).toBeDefined();
    // The runtime store may keep `second` while a rotated recovery shelf still names it (F6); the bundle itself omits it.
  } finally {
    await session.close();
  }
});

it('keeps a projection a preserved unreadable shelf record names, and drops one no record names', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  const raw = {
    version: 1,
    sources: [
      shelf().sources[0],
      { id: 's_1123456789', kind: 'future-kind', title: 'A newer record', origin: { importedAt: STAMP, via: 'file' }, text: { artifact: OLD } },
    ],
    annotations: [],
  };
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode(JSON.stringify(raw)));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  await writeSourceFile(store, projectId, OTHER, bytes);
  const removed = await sweepStoredSourceProjections(store, projectId, still(shelf()));
  expect(removed).toEqual([OTHER]);
  expect(await readSourceFile(store, projectId, OLD)).toBeDefined();
  expect(await readSourceFile(store, projectId, OTHER)).toBeUndefined();
  // The same holds for a bundle: the unreadable record's projection is carried and the unnamed one is left out.
  await writeSourceFile(store, projectId, OTHER, bytes);
  const parts = await readSourceBundleParts(store, projectId, () => new Set([CURRENT]));
  expect(parts.sourceFiles[OLD]).toBeDefined();
  expect(parts.sourceFiles[OTHER]).toBeUndefined();
});

it('sweeps nothing and keeps every projection for a newer-format shelf', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode(JSON.stringify({ version: 2, sources: [], annotations: [] })));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  const removed = await sweepStoredSourceProjections(store, projectId, still(shelf()));
  expect(removed).toEqual([]);
  expect(await readSourceFile(store, projectId, OLD)).toBeDefined();
  const parts = await readSourceBundleParts(store, projectId, () => new Set([CURRENT]));
  expect(parts.sourceFiles[CURRENT]).toBeDefined();
  expect(parts.sourceFiles[OLD]).toBeDefined();
});

it('keeps every projection when an unreadable shelf record has a shape reachability cannot read', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  const raw = {
    version: 1,
    sources: [shelf().sources[0], { id: 's_1123456789', text: 'not a record this build understands' }],
    annotations: [],
  };
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode(JSON.stringify(raw)));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  expect(await sweepStoredSourceProjections(store, projectId, still(shelf()))).toEqual([]);
  expect(await readSourceFile(store, projectId, OLD)).toBeDefined();
  const parts = await readSourceBundleParts(store, projectId, () => new Set([CURRENT]));
  expect(parts.sourceFiles[OLD]).toBeDefined();
});

it('keeps a projection the bundled shelf snapshot names even when live reachability has moved on', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  // The stored snapshot names OLD; the writer undid the re-extraction while the read was pending, so live reach names only CURRENT.
  const snapshot = { ...shelf(), sources: shelf().sources.map((entry) => ({ ...entry, text: { ...entry.text, artifact: OLD } })) };
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode(JSON.stringify(snapshot)));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  const parts = await readSourceBundleParts(store, projectId, () => new Set([CURRENT]));
  expect(Object.keys(parts.sourceFiles).sort()).toEqual([CURRENT, OLD]);
});

it('reads the live shelf on every sweep check and keeps a pinned save snapshot as protected paths', async () => {
  const held = new Set<string>();
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', {
    locks: {
      request: (name: string, _options: unknown, callback: () => Promise<void>) => {
        if (held.has(name)) return Promise.reject(new Error('The lease is still held.'));
        held.add(name);
        return callback().finally(() => held.delete(name));
      },
    },
  });
  const base = shelf().sources[0]!;
  const canonical: SourcesFileData = { version: 1, sources: [{ ...base, text: { extractor: 'test-1', sha256: 'a'.repeat(64), extractedAt: STAMP } }], annotations: [] };
  const state = createProjectState(createEmptyManifest('Research notes', new Date(STAMP)));
  state.sources = canonical;
  const { session } = await openSession(state, { written: true });
  try {
    const sweep = session.sourceProjectionSweep();
    const before = await sweep();
    expect(before.shelf).toBe(session.state.sources);
    // A rename with no captured re-extraction projection leaves the retention revision alone but replaces the shelf.
    expect((await session.renameSource({ sourceId: ID, title: 'Renamed' })).ok).toBe(true);
    const after = await sweep();
    expect(after.revision).toBe(before.revision);
    expect(after.shelf).toBe(session.state.sources);
    expect(after.shelf).not.toBe(before.shelf);
    expect(session.state.sources?.sources[0]?.title).toBe('Renamed');
    // A snapshot a save wrote stays protected on every read, even once the live shelf has moved on.
    const written = session.state.sources;
    const pinnedShelf: SourcesFileData = { ...shelf(), sources: shelf().sources.map((entry) => ({ ...entry, text: { ...entry.text, artifact: OLD } })) };
    const pinned = session.sourceProjectionSweep(pinnedShelf);
    expect((await session.renameSource({ sourceId: ID, title: 'Again' })).ok).toBe(true);
    const check = await pinned();
    expect(check.shelf).toBe(session.state.sources);
    expect(check.shelf).not.toBe(written);
    expect(check.preserved).toContain(OLD);
  } finally {
    await session.close();
  }
});

it('keeps a projection a retained recovery shelf names so recovery restores a readable record after a sweep', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  const recoveryShelf = { ...shelf(), sources: shelf().sources.map((entry) => ({ ...entry, text: { ...entry.text, artifact: OLD } })) };
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode(JSON.stringify(shelf())));
  await writeSourceFile(store, projectId, 'sources.json.bak.1', new TextEncoder().encode(JSON.stringify(recoveryShelf)));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  await writeSourceFile(store, projectId, OTHER, bytes);
  // With no undo stack to retain it, OLD survives only because the retained recovery generation names it.
  const removed = await sweepStoredSourceProjections(store, projectId, still(shelf()));
  expect(removed).toEqual([OTHER]);
  expect(await readSourceFile(store, projectId, OLD)).toEqual(bytes);
  // The live shelf is damaged: automatic recovery restores the generation naming OLD, whose projection is still there.
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode('{ not json'));
  const recovered = await loadSources(runtimeSourceArtifactFs(store, projectId), { readOnly: true });
  expect(recovered.status).toBe('recovered');
  expect(recovered.file.sources[0]?.text?.artifact).toBe(OLD);
  expect(await readSourceFile(store, projectId, OLD)).toEqual(bytes);
});

it('sweeps nothing when a retained recovery shelf cannot be read completely', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode(JSON.stringify(shelf())));
  await writeSourceFile(store, projectId, 'sources.json.bak.1', new TextEncoder().encode('{ damaged'));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  expect(await sweepStoredSourceProjections(store, projectId, still(shelf()))).toEqual([]);
  expect(await readSourceFile(store, projectId, OLD)).toBeDefined();
});

it('rechecks a matching artifact against the bytes the preflight saw', async () => {
  const { store, projectId } = await runtime();
  const fs = new MemoryArtifactFs();
  const bytes = new Uint8Array([1, 2, 3]);
  await writeSourceFile(store, projectId, SOURCE, bytes);
  await fs.writeBytesAtomic(SOURCE, bytes);
  const { missing, matched } = await preflightStoredSourceFiles(store, projectId, fs);
  expect(missing).toEqual([]);
  expect(await recheckStoredSourceFiles(fs, matched)).toEqual([]);
  await fs.writeBytesAtomic(SOURCE, new Uint8Array([9]));
  expect(await recheckStoredSourceFiles(fs, matched)).toEqual([SOURCE]);
  await fs.remove(SOURCE);
  expect(await recheckStoredSourceFiles(fs, matched)).toEqual([SOURCE]);
});

it('reports a source whose existence check fails as differing instead of copying it', async () => {
  const { store, projectId } = await runtime();
  class UnreadableExistsFs extends MemoryArtifactFs {
    override async exists(path: string): Promise<boolean> {
      if (path === SOURCE) throw new Error('access denied');
      return super.exists(path);
    }
  }
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1, 2, 3]));
  const plan = await presentStoredSourceFiles(store, projectId, new UnreadableExistsFs(), [SOURCE]);
  expect(plan).toEqual({ copy: [], differing: [SOURCE], identical: [] });
});

it('preflight refuses a differing artifact before writing any missing artifact', async () => {
  const { store, projectId } = await runtime();
  const fs = new MemoryArtifactFs();
  const missing = 'sources/s_1123456789.pdf';
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1]));
  await writeSourceFile(store, projectId, missing, new Uint8Array([2]));
  await fs.writeBytesAtomic(SOURCE, new Uint8Array([9]));
  await expect(preflightStoredSourceFiles(store, projectId, fs)).rejects.toThrow('already in the folder with other contents');
  expect(await fs.exists(missing)).toBe(false);
  expect(await readSourceFile(store, projectId, SOURCE)).toEqual(new Uint8Array([1]));
});
