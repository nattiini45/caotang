/** The source metadata descriptors' own validation rules. */

import { describe, expect, it } from 'vitest';
import { SOURCE_ANNOTATIONS_MAX, sourceValidationCommands as sourceCommands } from '../src/descriptors-sources-validate.js';
import { makeSnapshot } from './fixtures.js';

const SOURCE_ID = 's_7K2QX9M4A1';
const ANNOTATION_ID = 'h_5T4RW9KZB2';
const anchor = {
  address: { page: 0 },
  from: 0,
  to: 4,
  exact: 'note',
  prefix: '',
  suffix: '',
  sourceSha: 'a'.repeat(64),
  textSha: 'b'.repeat(64),
};

function snapshot(options: { text?: boolean; annotations?: number; citation?: boolean; url?: string } = {}) {
  return makeSnapshot({
    sources: {
      sources: [{
        id: SOURCE_ID,
        kind: 'pdf',
        title: 'Crossing notes',
        authors: ['Ada Example'],
        year: 2020,
        bibliographyKey: 'crossing2020',
        tags: ['crossing'],
        sha256: 'a'.repeat(64),
        ...(options.url === undefined ? {} : { origin: { url: options.url } }),
        ...(options.text === false ? {} : { text: { sha256: 'b'.repeat(64) } }),
      }],
      annotations: Array.from({ length: options.annotations ?? 1 }, (_, index) => ({
        id: index === 0 ? ANNOTATION_ID : `h_${String(index).padStart(10, '0')}`,
        sourceId: SOURCE_ID,
        kind: options.citation === true ? 'citation' : 'highlight',
      })),
    },
  });
}

describe('source.annotate validation', () => {
  it('refuses a batch that both updates and deletes one annotation', () => {
    const result = sourceCommands.sourceAnnotate.validate({
      ops: [
        { action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor },
        { action: 'update', annotationId: ANNOTATION_ID, note: null, tags: null },
        { action: 'delete', annotationId: ANNOTATION_ID },
      ],
    }, snapshot());
    expect(result.ok).toBe(false);
  });

  it('accepts independent create, update and delete operations', () => {
    const result = sourceCommands.sourceAnnotate.validate({
      ops: [
        { action: 'create', sourceId: SOURCE_ID, kind: 'citation', anchor, note: 'Evidence', tags: ['crossing'] },
        { action: 'update', annotationId: ANNOTATION_ID, note: null },
      ],
    }, snapshot());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.ops).toHaveLength(2);
  });

  it('refuses a scan, a duplicate target, an empty batch and the project cap', () => {
    expect(sourceCommands.sourceAnnotate.validate({ ops: [{ action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor }] }, snapshot({ text: false })).ok).toBe(false);
    expect(sourceCommands.sourceAnnotate.validate({ ops: [
      { action: 'update', annotationId: ANNOTATION_ID, note: 'one' },
      { action: 'delete', annotationId: ANNOTATION_ID },
    ] }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceAnnotate.validate({ ops: [] }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceAnnotate.validate({ ops: [{ action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor }] }, snapshot({ annotations: SOURCE_ANNOTATIONS_MAX })).ok).toBe(false);
  });

  it('counts the batch whole, so a create replacing a delete passes at the cap', () => {
    const result = sourceCommands.sourceAnnotate.validate({
      ops: [
        { action: 'delete', annotationId: ANNOTATION_ID },
        { action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor },
      ],
    }, snapshot({ annotations: SOURCE_ANNOTATIONS_MAX }));
    expect(result.ok).toBe(true);
  });

  it('refuses an anchor whose text, offsets, context or page fractions are outside the anchor contract', () => {
    const create = (changed: object) => sourceCommands.sourceAnnotate.validate({
      ops: [{ action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor: { ...anchor, ...changed } }],
    }, snapshot());
    expect(create({ exact: '' }).ok).toBe(false);
    expect(create({ exact: 'x'.repeat(4_001), to: 4_001 }).ok).toBe(false);
    expect(create({ to: 5 }).ok).toBe(false);
    expect(create({ prefix: 'x'.repeat(33) }).ok).toBe(false);
    expect(create({ suffix: 'x'.repeat(33) }).ok).toBe(false);
    expect(create({ rects: [{ x: -0.1, y: 0, w: 0.5, h: 0.5 }] }).ok).toBe(false);
    expect(create({ rects: [{ x: 0, y: 0, w: 1.1, h: 0.5 }] }).ok).toBe(false);
    expect(create({ unseen: true }).ok).toBe(false);
    expect(create({ sourceSha: 'c'.repeat(64) }).ok).toBe(false);
    expect(create({ textSha: 'c'.repeat(64) }).ok).toBe(false);
  });

  it('refuses an undeclared operation key rather than dropping it', () => {
    const result = sourceCommands.sourceAnnotate.validate({
      ops: [{ action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor, origin: 'agent' }],
    }, snapshot());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('"origin"');
  });
});

describe('source.delete validation', () => {
  it('refuses a cited source until deleteCitations is true', () => {
    const state = snapshot({ citation: true });
    const refused = sourceCommands.sourceDelete.validate({ sourceId: SOURCE_ID }, state);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toContain('cited once');
    const accepted = sourceCommands.sourceDelete.validate({ sourceId: SOURCE_ID, deleteCitations: true }, state);
    expect(accepted.ok).toBe(true);
  });

  it('accepts a source whose annotations are highlights without deleteCitations', () => {
    expect(sourceCommands.sourceDelete.validate({ sourceId: SOURCE_ID }, snapshot()).ok).toBe(true);
  });
});


describe('source.rename validation', () => {
  it('trims and accepts a new title, and refuses a blank, long, absent or unchanged one', () => {
    const accepted = sourceCommands.sourceRename.validate({ sourceId: SOURCE_ID, title: '  Crossing studies  ' }, snapshot());
    expect(accepted.ok).toBe(true);
    if (accepted.ok) expect(accepted.value.title).toBe('Crossing studies');
    expect(sourceCommands.sourceRename.validate({ sourceId: SOURCE_ID, title: '   ' }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceRename.validate({ sourceId: SOURCE_ID, title: 'x'.repeat(301) }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceRename.validate({ sourceId: 's_ZZZZZZZZZZ', title: 'New' }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceRename.validate({ sourceId: SOURCE_ID, title: 'Crossing notes' }, snapshot()).ok).toBe(false);
  });
});

describe('source.setMeta validation', () => {
  it('accepts editable metadata fields and null clears', () => {
    const result = sourceCommands.sourceSetMeta.validate({
      sourceId: SOURCE_ID,
      patch: { authors: ['Ada Example', 'Ben Example'], year: 2021, bibliographyKey: 'example2021', tags: ['method', 'crossing'] },
    }, snapshot());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.patch).toEqual({ authors: ['Ada Example', 'Ben Example'], year: 2021, bibliographyKey: 'example2021', tags: ['method', 'crossing'] });
    expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { authors: null, year: null, bibliographyKey: null, tags: null } }, snapshot()).ok).toBe(true);
    const mixed = sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { year: 2021, tags: ['crossing'] } }, snapshot());
    expect(mixed.ok).toBe(true);
    if (mixed.ok) expect(mixed.value.patch).toEqual({ year: 2021 });
  });

  it('refuses an empty patch, an undeclared key, bad values and a patch that changes nothing', () => {
    expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: {} }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { publisher: 'Nowhere' } }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { authors: [''] } }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { year: 2020.5 } }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { year: 0 } }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { year: 2201 } }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { bibliographyKey: 'not a key' } }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { tags: ['crossing'] } }, snapshot()).ok).toBe(false);
  });

  it('accepts a complete http or https address, refuses a bare or non-http one, and clears it with null', () => {
    const accepted = sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { url: '  https://example.com/tide-study  ' } }, snapshot());
    expect(accepted.ok).toBe(true);
    if (accepted.ok) expect(accepted.value.patch).toEqual({ url: 'https://example.com/tide-study' });
    for (const url of ['https://', 'http://', 'ftp://example.com/tide', `https://example.com/${'x'.repeat(2000)}`]) {
      expect(sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { url } }, snapshot()).ok).toBe(false);
    }
    const cleared = sourceCommands.sourceSetMeta.validate({ sourceId: SOURCE_ID, patch: { url: null } }, snapshot({ url: 'https://example.com/tide-study' }));
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect(cleared.value.patch).toEqual({ url: null });
  });
});

describe('source.reanchor validation', () => {
  it('accepts a complete anchor of the current projection', () => {
    const result = sourceCommands.sourceReanchor.validate({ annotationId: ANNOTATION_ID, anchor }, snapshot());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.annotationId).toBe(ANNOTATION_ID);
      expect(result.value.anchor).toEqual(anchor);
    }
  });

  it('refuses an absent annotation, a scan, and an anchor of other bytes or another projection', () => {
    expect(sourceCommands.sourceReanchor.validate({ annotationId: 'h_ZZZZZZZZZZ', anchor }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceReanchor.validate({ annotationId: ANNOTATION_ID, anchor }, snapshot({ text: false })).ok).toBe(false);
    expect(sourceCommands.sourceReanchor.validate({ annotationId: ANNOTATION_ID, anchor: { ...anchor, sourceSha: 'c'.repeat(64) } }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceReanchor.validate({ annotationId: ANNOTATION_ID, anchor: { ...anchor, textSha: 'c'.repeat(64) } }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceReanchor.validate({ annotationId: ANNOTATION_ID, anchor: { ...anchor, exact: '' } }, snapshot()).ok).toBe(false);
    expect(sourceCommands.sourceReanchor.validate({ annotationId: ANNOTATION_ID }, snapshot()).ok).toBe(false);
  });
});
