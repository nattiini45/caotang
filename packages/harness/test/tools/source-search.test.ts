import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@caotang/store';

import { createSourceSearchPort } from '../../src/tools/source-search-port.js';
import { createObservationTable, covers } from '../../src/tools/source-observations.js';
import type { ContextOverrides } from '@caotang/context';

function stateWithSources(): ProjectState {
  return {
    manifest: { tree: [] },
    sources: {
      sources: [
        { id: 's_AAAAAAAAAA', kind: 'pdf', title: 'A Study', text: { extractor: 'test', sha256: 'a'.repeat(64), extractedAt: '2026-01-01T00:00:00.000Z' }, origin: { importedAt: '2026-01-01T00:00:00.000Z', via: 'file' }, addedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        { id: 's_BBBBBBBBBB', kind: 'pdf', title: 'Another', text: { extractor: 'test', sha256: 'b'.repeat(64), extractedAt: '2026-01-01T00:00:00.000Z' }, origin: { importedAt: '2026-01-01T00:00:00.000Z', via: 'file' }, addedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      ],
      annotations: [],
    },
  } as unknown as ProjectState;
}

function pinned(ids: readonly string[]): ContextOverrides {
  return { include: ids.map((id) => ({ kind: 'source' as const, id })) };
}

const HITS = [
  { sourceId: 's_AAAAAAAAAA', page: 2, from: 10, to: 19, snippet: 'the tide turned' },
];

describe('source.search (sources-and-evidence.md §4.2)', () => {
  it('returns hits only for the sources the turn pinned, even when the backend holds more', async () => {
    const asked: string[][] = [];
    const port = createSourceSearchPort({
      searchSources: async (sourceIds) => {
        asked.push([...sourceIds]);
        return HITS;
      },
    });
    const context = { state: stateWithSources(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never;
    const result = await port({ query: 'tide' }, context);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.value.data as { hits: readonly { sourceId: string; page: number; from: number; to: number; snippet: string }[] };
    expect(data.hits).toEqual(HITS);
    expect(asked).toEqual([['s_AAAAAAAAAA']]);
  });

  it('refuses a search naming a source the turn has not pinned, naming the pin as the fix', async () => {
    const port = createSourceSearchPort({ searchSources: async () => [] });
    const result = await port({ query: 'tide', sourceId: 's_BBBBBBBBBB' }, { state: stateWithSources(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('not pinned');
    expect(result.error.correctiveHint).toContain('pin the source');
  });

  it('refuses when the turn pins no source at all', async () => {
    const port = createSourceSearchPort({ searchSources: async () => [] });
    const result = await port({ query: 'tide' }, { state: stateWithSources(), contextOverrides: pinned([]) } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.correctiveHint).toContain('pin');
  });

  it('refuses a blank query with the corrective a search term is', async () => {
    const port = createSourceSearchPort({ searchSources: async () => [] });
    const result = await port({ query: '   ' }, { state: stateWithSources(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never);
    expect(result.ok).toBe(false);
  });

  it('scopes the backend call to the one named pinned source when sourceId is given', async () => {
    const asked: string[][] = [];
    const port = createSourceSearchPort({
      searchSources: async (sourceIds) => {
        asked.push([...sourceIds]);
        return [];
      },
    });
    const context = { state: stateWithSources(), contextOverrides: pinned(['s_AAAAAAAAAA', 's_BBBBBBBBBB']) } as never;
    await port({ query: 'tide', sourceId: 's_BBBBBBBBBB' }, context);
    expect(asked).toEqual([['s_BBBBBBBBBB']]);
  });

  it('refuses a source that is not on the shelf', async () => {
    const port = createSourceSearchPort({ searchSources: async () => [] });
    const result = await port({ query: 'tide', sourceId: 's_MISSING000' }, { state: stateWithSources(), contextOverrides: pinned(['s_MISSING000']) } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not-found');
  });

  it('caps the answer at eight hits however many the backend scored', async () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ sourceId: 's_AAAAAAAAAA', page: index + 1, from: 0, to: 4, snippet: `hit ${index}` }));
    const port = createSourceSearchPort({ searchSources: async () => many });
    const result = await port({ query: 'hit' }, { state: stateWithSources(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.value.data as { hits: readonly unknown[] };
    expect(data.hits).toHaveLength(8);
  });
});

describe('source.search scan and availability edges', () => {
  it('refuses a scan source aloud, naming the re-extraction as the fix', async () => {
    const scanned = {
      manifest: { tree: [] },
      sources: {
        sources: [{ id: 's_SCANNED000', kind: 'pdf', title: 'Scanned', limitation: 'scan', origin: { importedAt: '2026-01-01T00:00:00.000Z', via: 'file' }, addedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }],
        annotations: [],
      },
    } as unknown as ProjectState;
    const port = createSourceSearchPort({ searchSources: async () => [] });
    const result = await port({ query: 'tide' }, { state: scanned, contextOverrides: pinned(['s_SCANNED000']) } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('scan');
    expect(result.error.correctiveHint).toContain('re-extract');
  });

  it('refuses aloud when the index cannot answer, never as an empty result', async () => {
    const port = createSourceSearchPort({ searchSources: async () => undefined });
    const result = await port({ query: 'tide' }, { state: stateWithSources(), contextOverrides: pinned(['s_AAAAAAAAAA']) } as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('io-error');
  });
  it('carries a block hit through and records it as an observed passage', async () => {
    const table = createObservationTable();
    const blockHits = [{ sourceId: 's_AAAAAAAAAA', block: 'b_3', from: 4, to: 17, snippet: 'the tide turned' }];
    const port = createSourceSearchPort({ searchSources: async () => blockHits }, table);
    const context = { state: stateWithSources(), contextOverrides: pinned(['s_AAAAAAAAAA']), turnId: 'turn-b' } as never;
    const result = await port({ query: 'tide' }, context);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = result.value.data as { hits: readonly { sourceId: string; block?: string }[] };
    expect(data.hits).toEqual(blockHits);
    expect(covers(table.of('turn-b'), 's_AAAAAAAAAA', { block: 'b_3' }, 4, 17)).toBe(true);
    expect(covers(table.of('turn-b'), 's_AAAAAAAAAA', { block: 'b_3' }, 4, 18)).toBe(false);
    expect(covers(table.of('turn-b'), 's_AAAAAAAAAA', { page: 1 }, 4, 17)).toBe(false);
  });
});
