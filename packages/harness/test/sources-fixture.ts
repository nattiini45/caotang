/**
 * The smallest honest source shelf, and what its read and search ports are handed: a projection builder and host, a
 * pinned-reading override, a shelf with one pdf source (annotated or not), and one with two. Shared by the source.cite,
 * source.read/source.list and source.search tests, which each keep their own projection content.
 */

import type { ProjectState } from '@caotang/store';
import type { ReadingProjection } from '@caotang/sources';
import type { ContextOverrides } from '@caotang/context';

export function stateWithSource(annotated = false): ProjectState {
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
      annotations: annotated
        ? [{ id: 'h_AAAAAAAAAA', sourceId: 's_AAAAAAAAAA', address: { page: 1 }, from: 0, to: 4, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }]
        : [],
    },
  } as unknown as ProjectState;
}

export function stateWithSources(): ProjectState {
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

export function projection(pages: readonly (readonly string[])[]): ReadingProjection {
  return {
    version: 1,
    extractor: 'test',
    pages: pages.map((lines) => ({ width: 100, height: 100, lines })),
  };
}

export function hostOf(map: Readonly<Record<string, ReadingProjection | undefined>>) {
  return { readProjection: async (sourceId: string) => map[sourceId] };
}

export function pinned(ids: readonly string[]): ContextOverrides {
  return { include: ids.map((id) => ({ kind: 'source' as const, id })) };
}
