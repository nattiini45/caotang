import { describe, expect, it } from 'vitest';

import type { Source, SourceAnnotation } from '@caotang/sources';

import { importedSourceRows, readableProjection, sourceKindOfFile, sourceShelfRows } from '../src/components/source-shelf-model.js';

function source(id: string, title: string, addedAt: string, extra: Partial<Source> = {}): Source {
  return {
    id,
    kind: 'pdf',
    title,
    origin: { importedAt: addedAt, via: 'file' },
    addedAt,
    updatedAt: addedAt,
    ...extra,
  };
}

function annotation(id: string, sourceId: string): SourceAnnotation {
  return {
    id,
    sourceId,
    anchor: { sourceSha: 'a'.repeat(64), textSha: 'b'.repeat(64), page: 1, exact: 'passage' },
    color: 'yellow',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('sourceKindOfFile', () => {
  it('lets a supported extension win over conflicting PDF metadata and keeps the MIME fallback for an unknown name', () => {
    expect(sourceKindOfFile({ name: 'notes.txt', type: 'application/pdf' })).toBe('text');
    expect(sourceKindOfFile({ name: 'manuscript.docx', type: 'application/pdf' })).toBe('docx');
    expect(sourceKindOfFile({ name: 'manuscript.odt', type: 'application/pdf' })).toBe('odt');
    expect(sourceKindOfFile({ name: 'paper.pdf', type: 'text/plain' })).toBe('pdf');
    expect(sourceKindOfFile({ name: 'extensionless', type: 'application/pdf' })).toBe('pdf');
    expect(sourceKindOfFile({ name: 'extensionless' })).toBeUndefined();
  });

  it('maps every accepted extension to the kind and reader the shelf chooses', () => {
    expect(sourceKindOfFile({ name: 'paper.pdf' })).toBe('pdf');
    expect(sourceKindOfFile({ name: 'scan', type: 'application/pdf' })).toBe('pdf');
    expect(sourceKindOfFile({ name: 'notes.txt' })).toBe('text');
    expect(sourceKindOfFile({ name: 'notes.md' })).toBe('text');
    expect(sourceKindOfFile({ name: 'page.HTML' })).toBe('html');
    expect(sourceKindOfFile({ name: 'page.xhtml' })).toBe('html');
    expect(sourceKindOfFile({ name: 'book.epub' })).toBe('epub');
    expect(sourceKindOfFile({ name: 'letter.rtf' })).toBe('rtf');
    expect(sourceKindOfFile({ name: 'manuscript.docx' })).toBe('docx');
    expect(sourceKindOfFile({ name: 'manuscript.odt' })).toBe('odt');
    expect(sourceKindOfFile({ name: 'archive.zip' })).toBeUndefined();
    expect(sourceKindOfFile({ name: 'manuscript.doc' })).toBeUndefined();
  });
});

describe('sourceShelfRows', () => {
  it('orders newest first, counts annotations and filters the shelf text', () => {
    const rows = sourceShelfRows(
      [
        source('s_old', 'Old study', '2025-01-01T00:00:00.000Z'),
        source('s_new', 'New study', '2026-01-01T00:00:00.000Z', { authors: ['Ada Writer'], year: 2026 }),
      ],
      [annotation('h_one', 's_new'), annotation('h_two', 's_new')],
      'ada 2026',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source.id).toBe('s_new');
    expect(rows[0]?.annotations).toBe(2);

    expect(sourceShelfRows([source('s_b', 'B', '2025-01-02T00:00:00.000Z'), source('s_a', 'A', '2025-01-01T00:00:00.000Z')], [], '')[0]?.source.id).toBe('s_b');
  });

  it('filters by one tag and by sources with no annotations', () => {
    const tagged = source('s_tagged', 'Tagged', '2026-01-01T00:00:00.000Z', { tags: ['method'] });
    const plain = source('s_plain', 'Plain', '2026-01-02T00:00:00.000Z');
    const rows = [tagged, plain];
    expect(sourceShelfRows(rows, [], '', { kind: 'tag', tag: 'method' }).map((row) => row.source.id)).toEqual(['s_tagged']);
    expect(sourceShelfRows(rows, [annotation('h_one', 's_tagged')], '', { kind: 'no-annotations' }).map((row) => row.source.id)).toEqual(['s_plain']);
  });
});

describe('importedSourceRows', () => {
  it('reads both command result shapes', () => {
    expect(importedSourceRows({ sourceId: 's_one', outcome: 'imported', scan: false })).toEqual([{ sourceId: 's_one', outcome: 'imported', scan: false }]);
    expect(importedSourceRows({ items: [{ sourceId: 's_one', outcome: 'existing', scan: true }] })).toEqual([{ sourceId: 's_one', outcome: 'existing', scan: true }]);
    expect(importedSourceRows(null)).toEqual([]);
  });
});

describe('readableProjection', () => {
  it('accepts the stored projection shape and refuses damaged project data', () => {
    expect(readableProjection({ version: 1, pages: [{ width: 1, height: 2, lines: ['line'], items: [{ line: 0, text: 'line', x: 0, y: 0, w: 1, h: 0.1 }] }] })).not.toBeNull();
    expect(readableProjection({ version: 1, pages: [{ width: 1, height: 2, lines: ['line'], items: [{ line: 0, text: 'line', x: Number.NaN, y: 0, w: 1, h: 0.1 }] }] })).toBeNull();
    expect(readableProjection({ version: 2, pages: [] })).toBeNull();
  });

  it('refuses malformed block projections before they reach the block reader or shelf search', () => {
    expect(readableProjection({ version: 1, blocks: [{ id: 'b_1', lines: ['A paragraph.'] }] })).not.toBeNull();
    expect(readableProjection({ version: 1, blocks: [{ id: 1, lines: ['A paragraph.'] }] })).toBeNull();
    expect(readableProjection({ version: 1, blocks: [{ id: 'b_1', lines: 'A paragraph.' }] })).toBeNull();
    expect(readableProjection({ version: 1, blocks: [{ id: 'b_1', lines: [2] }] })).toBeNull();
    expect(readableProjection({ version: 1, blocks: 'not a list' })).toBeNull();
  });
});
