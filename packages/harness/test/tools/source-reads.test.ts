import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@caotang/store';
import type { ReadingProjection } from '@caotang/sources';

import { pinnedSourceIds, SOURCE_READ_CHARS } from '../../src/tools/source-reads.js';
import { createSourceReadPorts } from '../../src/tools/source-reads-port.js';
import type { ContextOverrides } from '@caotang/context';

/** The smallest honest shelf state: one pdf source with a projection of short pages. */
function stateWithSource(): ProjectState {
  return {
    manifest: { tree: [] },
    sources: {
      sources: [
        {
          id: 's_AAAAAAAAAA',
          kind: 'pdf',
          title: 'A Study',
          file: 'sources/s_AAAAAAAAAA.pdf',
          sha256: 'a'.repeat(64),
          bytes: 1000,
          origin: { importedAt: '2026-01-01T00:00:00.000Z', via: 'file' },
          addedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      annotations: [
        { id: 'h_AAAAAAAAAA', sourceId: 's_AAAAAAAAAA', address: { page: 1 }, from: 0, to: 4, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      ],
    },
  } as unknown as ProjectState;
}

function projection(pages: readonly (readonly string[])[]): ReadingProjection {
  return {
    version: 1,
    extractor: 'test',
    pages: pages.map((lines) => ({ width: 100, height: 100, lines })),
  };
}

const PROJECTION = projection([
  ['The tide turned at the harbour.', 'Mara counted the boats.'],
  ['A second page, quieter.', 'Nothing moved.'],
  ['The third page ends it.'],
]);

function hostOf(map: Readonly<Record<string, ReadingProjection | undefined>>) {
  return { readProjection: async (sourceId: string) => map[sourceId] };
}

function pinned(ids: readonly string[]): ContextOverrides {
  return { include: ids.map((id) => ({ kind: 'source' as const, id })) };
}

describe('source read rows (sources-and-evidence.md §4.2)', () => {
  it('source.list maps a pinned source page by page with its first words and annotation count', async () => {
    const ports = createSourceReadPorts(hostOf({ s_AAAAAAAAAA: PROJECTION }));
    const result = await ports['source.list']({ sourceId: 's_AAAAAAAAAA' }, { state: stateWithSource(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.value.data as { positions: { position: number; page: number; lead: string }[]; positionCount: number; annotations: number; source: { title: string } };
    expect(data.source.title).toBe('A Study');
    expect(data.positionCount).toBe(3);
    expect(data.annotations).toBe(1);
    expect(data.positions[0]).toEqual({ position: 1, page: 1, lead: 'The tide turned at the harbour. Mara counted the boats.' });
    expect(data.positions[1]?.position).toBe(2);
  });

  it('source.list refuses a source the turn has not pinned, naming the pin as the fix', async () => {
    const ports = createSourceReadPorts(hostOf({ s_AAAAAAAAAA: PROJECTION }));
    const result = await ports['source.list']({ sourceId: 's_AAAAAAAAAA' }, { state: stateWithSource(), contextOverrides: pinned([]) } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('not pinned');
    expect(result.error.correctiveHint).toContain('pin the source');
  });

  it('source.list refuses a source that is not on the shelf', async () => {
    const ports = createSourceReadPorts(hostOf({}));
    const result = await ports['source.list']({ sourceId: 's_MISSING000' }, { state: stateWithSource(), contextOverrides: pinned(['s_MISSING000']) } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not-found');
  });

  it('source.read returns one page joined, and refuses the same unpinned source', async () => {
    const ports = createSourceReadPorts(hostOf({ s_AAAAAAAAAA: PROJECTION }));
    const context = { state: stateWithSource(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never;
    const result = await ports['source.read']({ sourceId: 's_AAAAAAAAAA', from: 2 }, context);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.value.data as { text: string; from: number; to: number; nextOffset?: unknown };
    expect(data.text).toBe('A second page, quieter. Nothing moved.');
    expect(data.from).toBe(2);
    expect(data.to).toBe(2);
    expect(data.nextOffset).toBeUndefined();

    const unpinned = await ports['source.read']({ sourceId: 's_AAAAAAAAAA', from: 2 }, { state: stateWithSource(), contextOverrides: pinned([]) } as never);
    expect(unpinned.ok).toBe(false);
  });

  it('source.read joins a page range with blank lines and continues at nextOffset when the cap cuts it', async () => {
    const long = 'x'.repeat(SOURCE_READ_CHARS - 10);
    const big = projection([[long], ['the next page']]);
    const ports = createSourceReadPorts(hostOf({ s_AAAAAAAAAA: big }));
    const context = { state: stateWithSource(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never;
    const first = await ports['source.read']({ sourceId: 's_AAAAAAAAAA', from: 1, to: 2 }, context);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const data = first.value.data as { text: string; nextOffset?: { position: number; offset: number } };
    expect(data.text.length).toBeLessThanOrEqual(SOURCE_READ_CHARS);
    // The first page fills all but ten characters of the cap, so page 2 is cut after ten minus the separator: the continuation is inside page 2.
    expect(data.nextOffset).toEqual({ position: 2, offset: 8 });

    const continued = await ports['source.read']({ sourceId: 's_AAAAAAAAAA', from: data.nextOffset!.position, offset: data.nextOffset!.offset, to: 2 }, context);
    expect(continued.ok).toBe(true);
    if (!continued.ok) return;
    const rest = continued.value.data as { text: string; nextOffset?: unknown };
    expect(rest.text).toBe(' page');
  });

  it('source.read refuses a page past the end and an inverted range', async () => {
    const ports = createSourceReadPorts(hostOf({ s_AAAAAAAAAA: PROJECTION }));
    const context = { state: stateWithSource(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never;
    const past = await ports['source.read']({ sourceId: 's_AAAAAAAAAA', from: 9 }, context);
    expect(past.ok).toBe(false);
    if (past.ok) return;
    expect(past.error.message).toContain('3 positions');

    const inverted = await ports['source.read']({ sourceId: 's_AAAAAAAAAA', from: 3, to: 2 }, context);
    expect(inverted.ok).toBe(false);
  });

  it('source.read refuses when the projection cannot be read, as a scan has none', async () => {
    const ports = createSourceReadPorts(hostOf({}));
    const result = await ports['source.read']({ sourceId: 's_AAAAAAAAAA', from: 1 }, { state: stateWithSource(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.correctiveHint).toContain('scan');
  });

  it('pinnedSourceIds reads only source refs from the include list', () => {
    expect([...pinnedSourceIds({ include: [{ kind: 'source', id: 's_AAAAAAAAAA' }, { kind: 'doc', id: 'd' }, { kind: 'codex', id: 'c' }] })]).toEqual(['s_AAAAAAAAAA']);
    expect(pinnedSourceIds(undefined).size).toBe(0);
  });
});
