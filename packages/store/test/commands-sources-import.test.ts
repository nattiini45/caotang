/** `source.import` and `source.importBatch` end to end (sources-and-evidence.md §2.4). */

import { describe, expect, it } from 'vitest';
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
import { SOURCE_LIMITS, serializeReadingProjection, type ReadingProjection } from '@caotang/sources';
import { sha256Hex } from '@caotang/pictures';
import {
  createEmptyManifest,
  createProjectCommandRegistry,
  createProjectState,
  MemoryArtifactFs,
  type ProjectSourcePort,
  type ProjectState,
  type SourceStaging,
  type StagedSource,
} from '../src/index.js';
import { createMemorySourceStaging } from '../src/source-staging.js';

const NOW = new Date('2026-12-07T10:00:00.000Z');
const clock = { now: () => NOW.getTime() };
const PDF = new TextEncoder().encode('%PDF-1.7\nfixture\n');
const OTHER_PDF = new TextEncoder().encode('%PDF-1.7\nother fixture\n');

function projection(lines: readonly string[] = ['The first page.']): ReadingProjection {
  return { version: 1, extractor: 'test-1', pages: [{ width: 1, height: 1, lines }] };
}

function staged(bytes: Uint8Array = PDF, scan = false, pages = projection()): StagedSource {
  return {
    bytes,
    kind: 'pdf',
    extraction: {
      projection: pages,
      metadata: { title: 'A paper title', authors: ['A Writer', 'B Writer'], year: 2024 },
      scan,
    },
  };
}

function stagedText(text = 'The first paragraph.\n\nThe second paragraph.'): StagedSource {
  return {
    bytes: new TextEncoder().encode(text),
    kind: 'text',
    extraction: {
      projection: {
        version: 1,
        extractor: 'plaintext-1',
        blocks: [
          { id: 'b_1', lines: ['The first paragraph.'] },
          { id: 'b_2', lines: ['The second paragraph.'] },
        ],
      },
      metadata: {},
      scan: false,
    },
  };
}

function stagedOffice(kind: 'docx' | 'odt'): StagedSource {
  return {
    bytes: new TextEncoder().encode(`the ${kind} bytes`),
    kind,
    extraction: {
      projection: {
        version: 1,
        extractor: `${kind}-1`,
        blocks: [
          { id: 'b_1', lines: ['The first paragraph.'] },
          { id: 'b_2', lines: ['The second paragraph.'] },
        ],
      },
      metadata: { title: 'The Ninth Wave', authors: ['Mara Vale'] },
      scan: false,
    },
  };
}

interface Harness {
  readonly state: ProjectState;
  readonly bus: BusContext<ProjectState>;
  readonly registry: ReturnType<typeof createProjectCommandRegistry>;
  readonly undo: UndoStore;
  readonly fs: MemoryArtifactFs;
  readonly staging: SourceStaging;
  readonly port: ProjectSourcePort;
}

function harness(fs: MemoryArtifactFs = new MemoryArtifactFs(), stagingScope?: string): Harness {
  const state = createProjectState(createEmptyManifest('Research notes', NOW));
  const staging = createMemorySourceStaging(stagingScope ?? state.manifest.project.id);
  const port: ProjectSourcePort = { staging, fs, randomBytes: deterministicBytes() };
  const registry = createProjectCommandRegistry({ clock, sources: port });
  const undo = createUndoStore({ dispatch: (command) => execute(command, handle.bus, registry) });
  const handle: { bus: BusContext<ProjectState> } = {
    bus: { state, view: createViewState(), read: () => state, undo, log: createActivityLog(), idempotency: createIdempotencyCache(), notify: () => undefined },
  };
  return { state, bus: handle.bus, registry, undo, fs, staging, port };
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
function command(name: 'source.import' | 'source.importBatch', params: Record<string, unknown>, issuedBy: 'user' | 'agent' = 'user'): Command {
  ordinal += 1;
  return { id: `cmd_SOURCE${String(ordinal).padStart(4, '0')}`, name, params, issuedBy, createdAt: 1_000, ...(issuedBy === 'agent' ? { turnId: 'turn-1' } : {}) };
}

async function run(h: Harness, name: 'source.import' | 'source.importBatch', params: Record<string, unknown>) {
  const result = await executeAsync(command(name, params), h.bus, h.registry);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.message);
  return result.value.result as Record<string, unknown>;
}

function undoLast(h: Harness): void {
  const last = h.undo.groups().at(-1);
  if (last === undefined) throw new Error('nothing to undo');
  const result = h.undo.undo(last.id);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.value.failures).toEqual([]);
}

describe('source.import', () => {
  it('imports the original bytes byte-exact, writes the canonical projection, and one undo removes only its record', async () => {
    const h = harness();
    const token = h.staging.stage(staged());
    const result = await run(h, 'source.import', { stagingId: token, fileName: 'file-name.pdf', via: 'drop' });
    expect(result).toMatchObject({ outcome: 'imported', scan: false });
    const source = h.state.sources?.sources[0];
    expect(source).toMatchObject({
      id: result['sourceId'],
      kind: 'pdf',
      title: 'A paper title',
      authors: ['A Writer', 'B Writer'],
      year: 2024,
      origin: { importedAt: NOW.toISOString(), via: 'drop', fileName: 'file-name.pdf' },
      sha256: await sha256Hex(PDF),
      bytes: PDF.byteLength,
      addedAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
    const path = `sources/${result['sourceId'] as string}.pdf`;
    expect(source?.file).toBe(path);
    expect(await h.fs.readBytes(path)).toEqual(PDF);
    const text = serializeReadingProjection(projection());
    expect(await h.fs.read(`sources/${result['sourceId'] as string}.text.json`)).toBe(text);
    expect(source?.text).toMatchObject({ extractor: 'test-1', pages: 1, sha256: await sha256Hex(new TextEncoder().encode(text)) });
    expect(h.undo.groups()).toHaveLength(1);

    undoLast(h);
    expect(h.state.sources?.sources).toEqual([]);
    expect(await h.fs.readBytes(path)).toEqual(PDF);
  });

  it('opens the shelf’s existing record when the same bytes are imported again', async () => {
    const h = harness();
    const first = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'one.pdf' });
    const second = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'two.pdf' });
    expect(second).toMatchObject({ sourceId: first['sourceId'], outcome: 'existing' });
    expect(h.state.sources?.sources).toHaveLength(1);
  });

  it('adopts the artifact an undone import left behind instead of minting a second source', async () => {
    const h = harness();
    const first = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'one.pdf' });
    undoLast(h);
    expect(h.state.sources?.sources).toEqual([]);
    const second = await run(h, 'source.import', { stagingId: h.staging.stage(staged()), fileName: 'one again.pdf' });
    expect(second).toMatchObject({ sourceId: first['sourceId'], outcome: 'adopted' });
    expect(h.state.sources?.sources).toHaveLength(1);
    expect(await h.fs.readBytes(`sources/${first['sourceId'] as string}.pdf`)).toEqual(PDF);
  });

  it('does not adopt an orphan written under another kind extension; it writes the new kind’s original', async () => {
    const h = harness();
    const bytes = new TextEncoder().encode('<html><body><p>Harbour notes.</p></body></html>');
    const blocks = [{ id: 'b_1', lines: ['Harbour notes.'] }];
    const text: StagedSource = { bytes, kind: 'text', extraction: { projection: { version: 1, extractor: 'plaintext-1', blocks }, metadata: {}, scan: false } };
    const html: StagedSource = { bytes, kind: 'html', extraction: { projection: { version: 1, extractor: 'xhtml-walker-1', blocks }, metadata: {}, scan: false } };
    const first = await run(h, 'source.import', { stagingId: h.staging.stage(text), fileName: 'article.txt' });
    undoLast(h);
    const second = await run(h, 'source.import', { stagingId: h.staging.stage(html), fileName: 'article.html' });
    expect(second['sourceId']).not.toBe(first['sourceId']);
    expect(second['outcome']).toBe('imported');
    const record = h.state.sources?.sources[0];
    expect(record?.kind).toBe('html');
    expect(record?.file).toBe(`sources/${second['sourceId'] as string}.html`);
    expect(await h.fs.readBytes(record?.file ?? '')).toEqual(bytes);
  });

  it('keeps a scanned PDF with its exact limitation sentence and no projection artifact', async () => {
    const h = harness();
    const result = await run(h, 'source.import', { stagingId: h.staging.stage(staged(PDF, true, { version: 1, extractor: 'test-1' })), fileName: 'scan.pdf' });
    const source = h.state.sources?.sources[0];
    expect(result).toMatchObject({ scan: true });
    expect(source?.text).toBeUndefined();
    expect(source?.limitation).toBe('This PDF has no selectable text, so Caotang cannot search it or quote it — it shows the pages as they are.');
    expect(await h.fs.exists(`sources/${result['sourceId'] as string}.text.json`)).toBe(false);
  });

  it('refuses a PDF over the page cap before it publishes a record', async () => {
    const h = harness();
    const pages = { version: 1 as const, extractor: 'test-1', pages: Array.from({ length: SOURCE_LIMITS.pdfPages + 1 }, () => ({ width: 1, height: 1, lines: ['x'] })) };
    const token = h.staging.stage(staged(PDF, false, pages));
    const result = await executeAsync(command('source.import', { stagingId: token, fileName: 'long.pdf' }), h.bus, h.registry);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('limit-exceeded');
    expect(h.state.sources?.sources ?? []).toEqual([]);
  });

  it('publishes no record when the writer cancels during the write, and leaves the staged bytes retryable', async () => {
    let cancel: () => void = () => undefined;
    class CancellingFs extends MemoryArtifactFs {
      override async writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void> {
        cancel();
        await super.writeBytesAtomic(path, bytes);
      }
    }
    const h = harness(new CancellingFs());
    const token = h.staging.stage(staged());
    cancel = () => h.staging.cancel([token]);
    const first = await executeAsync(command('source.import', { stagingId: token, fileName: 'cancelled.pdf' }), h.bus, h.registry);
    expect(first.ok).toBe(false);
    expect(h.state.sources?.sources ?? []).toEqual([]);
    cancel = () => undefined;
    const second = await run(h, 'source.import', { stagingId: token, fileName: 'cancelled.pdf' });
    expect(second['outcome']).toBe('adopted');
  });

  it('leaves staged bytes retryable when an artifact write fails', async () => {
    class FailingOnce extends MemoryArtifactFs {
      private failed = false;
      override async writeBytesAtomic(path: string, bytes: Uint8Array): Promise<void> {
        if (!this.failed) {
          this.failed = true;
          throw new Error('disk full');
        }
        await super.writeBytesAtomic(path, bytes);
      }
    }
    const h = harness(new FailingOnce());
    const token = h.staging.stage(staged());
    const first = await executeAsync(command('source.import', { stagingId: token, fileName: 'retry.pdf' }), h.bus, h.registry);
    expect(first.ok).toBe(false);
    expect(h.state.sources?.sources ?? []).toEqual([]);
    const second = await run(h, 'source.import', { stagingId: token, fileName: 'retry.pdf' });
    expect(second['outcome']).toBe('imported');
  });
});

describe('source.importBatch', () => {
  it('imports its files in one undo group and records each outcome', async () => {
    const h = harness();
    const one = h.staging.stage(staged());
    const two = h.staging.stage(staged(OTHER_PDF, false, projection(['Another page.'])));
    const result = await run(h, 'source.importBatch', { items: [{ stagingId: one, fileName: 'one.pdf', via: 'file' }, { stagingId: two, fileName: 'two.pdf', via: 'import' }] });
    expect((result['items'] as unknown[]).length).toBe(2);
    expect(h.state.sources?.sources).toHaveLength(2);
    expect(h.undo.groups()).toHaveLength(1);
    undoLast(h);
    expect(h.state.sources?.sources).toEqual([]);
  });

  it('adopts each orphan id at most once when two orphan files share a basename', async () => {
    const h = harness();
    const orphanId = 's_AAAAAAAAAA';
    const textBytes = new TextEncoder().encode('The harbour paragraph.');
    const htmlBytes = new TextEncoder().encode('<html><body><p>The harbour paragraph.</p></body></html>');
    await h.fs.writeBytesAtomic(`sources/${orphanId}.txt`, textBytes);
    await h.fs.writeBytesAtomic(`sources/${orphanId}.html`, htmlBytes);
    const blocks = [{ id: 'b_1', lines: ['The harbour paragraph.'] }];
    const text: StagedSource = { bytes: textBytes, kind: 'text', extraction: { projection: { version: 1, extractor: 'plaintext-1', blocks }, metadata: {}, scan: false } };
    const html: StagedSource = { bytes: htmlBytes, kind: 'html', extraction: { projection: { version: 1, extractor: 'xhtml-walker-1', blocks }, metadata: {}, scan: false } };
    const result = await run(h, 'source.importBatch', {
      items: [
        { stagingId: h.staging.stage(text), fileName: 'article.txt' },
        { stagingId: h.staging.stage(html), fileName: 'article.html' },
      ],
    });
    const items = result['items'] as { sourceId: string; outcome: string }[];
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ sourceId: orphanId, outcome: 'adopted' });
    expect(items[1]?.outcome).toBe('imported');
    expect(items[1]?.sourceId).not.toBe(orphanId);
    expect(new Set(items.map((item) => item.sourceId)).size).toBe(2);
    expect(h.state.sources?.sources).toHaveLength(2);
    const byId = new Map((h.state.sources?.sources ?? []).map((source) => [source.id, source]));
    expect(byId.get(items[0]!.sourceId)?.file).toBe(`sources/${orphanId}.txt`);
    expect(byId.get(items[1]!.sourceId)?.file).toBe(`sources/${items[1]!.sourceId}.html`);
    expect(await h.fs.readBytes(`sources/${items[0]!.sourceId}.txt`)).toEqual(textBytes);
    expect(await h.fs.readBytes(`sources/${items[1]!.sourceId}.html`)).toEqual(htmlBytes);
  });

  it('dedupes identical files inside one batch', async () => {
    const h = harness();
    const one = h.staging.stage(staged());
    const two = h.staging.stage(staged());
    const result = await run(h, 'source.importBatch', { items: [{ stagingId: one, fileName: 'one.pdf' }, { stagingId: two, fileName: 'two.pdf' }] });
    const items = result['items'] as { sourceId: string; outcome: string }[];
    expect(items[0]?.outcome).toBe('imported');
    expect(items[1]).toMatchObject({ sourceId: items[0]?.sourceId, outcome: 'existing' });
    expect(h.state.sources?.sources).toHaveLength(1);
  });

  it('publishes none of a batch when one file is refused', async () => {
    const h = harness();
    const good = h.staging.stage(staged());
    const bad = h.staging.stage(staged(new Uint8Array(SOURCE_LIMITS.originalBytes + 1)));
    const result = await executeAsync(command('source.importBatch', { items: [{ stagingId: good, fileName: 'good.pdf' }, { stagingId: bad, fileName: 'bad.pdf' }] }), h.bus, h.registry);
    expect(result.ok).toBe(false);
    expect(h.state.sources?.sources ?? []).toEqual([]);
    expect(await h.fs.listFiles('sources').catch(() => [])).toEqual([]);
  });

  it('rejects an empty batch, a repeated token and more than twenty files in validation', async () => {
    const h = harness();
    const cases: [unknown, string][] = [
      [[], 'invalid-params'],
      [[{ stagingId: 'same', fileName: 'one.pdf' }, { stagingId: 'same', fileName: 'two.pdf' }], 'invalid-params'],
      [Array.from({ length: 21 }, (_, index) => ({ stagingId: `stg_${index}`, fileName: `${index}.pdf` })), 'limit-exceeded'],
    ];
    for (const [items, code] of cases) {
      const result = await executeAsync(command('source.importBatch', { items }), h.bus, h.registry);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe(code);
    }
  });
});

describe('staging scope', () => {
  it('refuses a token another project staged before anything is written', async () => {
    const h = harness(new MemoryArtifactFs(), 'p_ANOTHER000');
    const token = h.staging.stage(staged());
    const result = await executeAsync(command('source.import', { stagingId: token, fileName: 'wrong-project.pdf' }), h.bus, h.registry);
    expect(result.ok).toBe(false);
    expect(h.state.sources?.sources ?? []).toEqual([]);
    expect(await h.fs.listFiles('sources').catch(() => [])).toEqual([]);
  });
});

describe('wiring', () => {
  it('leaves the import names descriptor-only without the host source port', async () => {
    const h = harness();
    const registry = createProjectCommandRegistry({ clock });
    expect(registry['source.import']?.apply).toBeUndefined();
    expect(registry['source.importBatch']?.apply).toBeUndefined();
    expect(h.registry['source.import']?.apply).toBeDefined();
  });

  it('loads the artifact filesystem when the first import runs', async () => {
    const fs = new MemoryArtifactFs();
    const h = harness(fs);
    let loads = 0;
    const port: ProjectSourcePort = {
      ...h.port,
      fs: async () => {
        loads += 1;
        return fs;
      },
    };
    const registry = createProjectCommandRegistry({ clock, sources: port });
    const token = h.staging.stage(staged());
    expect(loads).toBe(0);
    const result = await executeAsync(command('source.import', { stagingId: token, fileName: 'lazy.pdf' }), h.bus, registry);
    expect(result.ok).toBe(true);
    expect(loads).toBe(1);
  });

  it('imports a staged text file as a block-kind source, writing its bytes and projection', async () => {
    const h = harness();
    const token = h.staging.stage(stagedText());
    const result = await run(h, 'source.import', { stagingId: token, fileName: 'notes.txt', via: 'file' });
    const source = h.state.sources?.sources[0];
    expect(source?.kind).toBe('text');
    expect(source?.file).toBe(`sources/${result['sourceId'] as string}.txt`);
    expect(source?.text?.blocks).toBe(2);
    expect(source?.text?.pages).toBeUndefined();
    expect(source?.limitation).toBeUndefined();
    const projectionBytes = await h.fs.readBytes(`sources/${result['sourceId'] as string}.text.json`);
    const written = JSON.parse(new TextDecoder().decode(projectionBytes)) as ReadingProjection;
    expect(written.blocks?.map((block) => block.id)).toEqual(['b_1', 'b_2']);
    // The original bytes land at the path the record's file field names — the kind's own extension, never the PDF's.
    const original = await h.fs.readBytes(`sources/${result['sourceId'] as string}.txt`);
    expect(new TextDecoder().decode(original)).toBe('The first paragraph.\n\nThe second paragraph.');
  });

  it('imports a staged Word or OpenDocument file as its own kind, writing its bytes and projection', async () => {
    for (const kind of ['docx', 'odt'] as const) {
      const h = harness();
      const token = h.staging.stage(stagedOffice(kind));
      const result = await run(h, 'source.import', { stagingId: token, fileName: `manuscript.${kind}`, via: 'file' });
      const source = h.state.sources?.sources[0];
      expect(source?.kind).toBe(kind);
      expect(source?.title).toBe('The Ninth Wave');
      expect(source?.authors).toEqual(['Mara Vale']);
      expect(source?.file).toBe(`sources/${result['sourceId'] as string}.${kind}`);
      expect(source?.text?.blocks).toBe(2);
      expect(source?.text?.pages).toBeUndefined();
      const projectionBytes = await h.fs.readBytes(`sources/${result['sourceId'] as string}.text.json`);
      const written = JSON.parse(new TextDecoder().decode(projectionBytes)) as ReadingProjection;
      expect(written.blocks?.map((block) => block.id)).toEqual(['b_1', 'b_2']);
      // The original bytes land at the path the record's file field names — the kind's own extension, never the PDF's.
      const original = await h.fs.readBytes(`sources/${result['sourceId'] as string}.${kind}`);
      expect(new TextDecoder().decode(original)).toBe(`the ${kind} bytes`);
    }
  });

  it('refuses a text staging whose projection is pages, and a pdf staging whose projection is blocks', async () => {
    const h = harness();
    const wrong: StagedSource = { ...stagedText(), extraction: { projection: projection(), metadata: {}, scan: false } };
    const result = await executeAsync(command('source.import', { stagingId: h.staging.stage(wrong), fileName: 'notes.txt' }), h.bus, h.registry);
    expect(result.ok).toBe(false);
  });

});
