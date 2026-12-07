import { describe, expect, it } from 'vitest';

import type { PlanCardView, PlanStepView } from '@caotang/harness';

import { editsForLeftOut, reviewItemsOf, reviewOffered } from '../src/app/review-model.js';

const step = (overrides: Partial<PlanStepView>): PlanStepView =>
  ({
    index: 0,
    origin: 0,
    tool: 'scene.draft',
    expect: '',
    risk: '',
    params: {},
    status: 'ready',
    badges: [],
    stale: false,
    cut: false,
    ...overrides,
  }) as PlanStepView;

const card = (steps: PlanStepView[], revision = 1): PlanCardView =>
  ({
    id: 'card',
    turnId: 'turn',
    kind: 'plan',
    revision,
    previewRevision: revision,
    from: 0,
    steps,
    approvable: true,
    canAcceptCut: false,
    cut: false,
  }) as PlanCardView;

describe('reviewItemsOf', () => {
  it('reads a scene draft as a new scene with an empty before', () => {
    const items = reviewItemsOf(
      card([step({ preview: { doc: 'The Friend', mode: 'draft', text: 'New prose here.', before: '' } })]),
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'scene', title: 'The Friend', badge: 'new', before: '', after: 'New prose here.' });
  });

  it('joins a continue onto its tail with a paragraph break', () => {
    const items = reviewItemsOf(
      card([step({ preview: { doc: 'The Landing', mode: 'continue', text: 'More words.', before: 'The tail of the body.' } })]),
    );
    expect(items[0]?.badge).toBe('continues');
    expect(items[0]?.after).toBe('The tail of the body.\n\nMore words.');
  });

  it('splices a rewrite into its range', () => {
    const items = reviewItemsOf(
      card([
        step({
          params: { mode: 'rewrite_selection' },
          preview: { doc: 'The Landing', mode: 'rewrite_selection', text: 'XX', before: 'context ferry context', range: { from: 8, to: 13 } },
        }),
      ]),
    );
    expect(items[0]?.after).toBe('context XX context');
    expect(items[0]?.before).toBe('context ferry context');
    expect(items[0]?.badge).toBe('rewrites');
  });

  it('reads each synopsis row as its own item with the previous text', () => {
    const items = reviewItemsOf(
      card([
        step({
          tool: 'synopsis.fill',
          params: { docs: ['The Landing', 'The Friend'] },
          preview: {
            rows: [
              { doc: 'The Landing', action: 'replace', synopsis: 'New.', previous: 'Old synopsis.' },
              { doc: 'The Friend', action: 'create', synopsis: 'First.', previous: '' },
            ],
          },
        }),
      ]),
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ key: '0:0', kind: 'synopsis', badge: 'replaces', before: 'Old synopsis.', after: 'New.' });
    expect(items[1]).toMatchObject({ key: '0:1', badge: 'new', before: '' });
  });

  it('skips steps that already ran', () => {
    const items = reviewItemsOf(card([step({ status: 'done', preview: { doc: 'X', mode: 'draft', text: 't', before: '' } })]));
    expect(items).toHaveLength(0);
  });

  it('carries the stale flag', () => {
    const items = reviewItemsOf(card([step({ stale: true, preview: { doc: 'X', mode: 'draft', text: 't', before: '' } })]));
    expect(items[0]?.stale).toBe(true);
  });
});

describe('reviewOffered', () => {
  it('is true for two or more targets', () => {
    const c = card([
      step({ preview: { doc: 'A', mode: 'draft', text: 'x', before: '' } }),
      step({ index: 1, origin: 1, preview: { doc: 'B', mode: 'draft', text: 'y', before: '' } }),
    ]);
    expect(reviewOffered(c)).toBe(true);
  });

  it('is true for a single rewrite selection', () => {
    const c = card([
      step({ params: { mode: 'rewrite_selection' }, preview: { doc: 'A', mode: 'rewrite_selection', text: 'x', before: 'b', range: { from: 0, to: 1 } } }),
    ]);
    expect(reviewOffered(c)).toBe(true);
  });

  it('is false for one plain draft', () => {
    const c = card([step({ preview: { doc: 'A', mode: 'draft', text: 'x', before: '' } })]);
    expect(reviewOffered(c)).toBe(false);
  });
});

describe('editsForLeftOut', () => {
  it('drops a whole step', () => {
    const c = card([step({ preview: { doc: 'A', mode: 'draft', text: 'x', before: '' } })]);
    expect(editsForLeftOut(c, new Set(['0']))).toEqual([{ op: 'drop', index: 0 }]);
  });

  it('sets the docs array without the left-out row', () => {
    const c = card([
      step({
        tool: 'synopsis.fill',
        params: { docs: ['The Landing', 'The Friend'] },
        preview: {
          rows: [
            { doc: 'The Landing', action: 'replace', synopsis: 'New.', previous: 'Old.' },
            { doc: 'The Friend', action: 'create', synopsis: 'First.', previous: '' },
          ],
        },
      }),
    ]);
    expect(editsForLeftOut(c, new Set(['0:1']))).toEqual([{ op: 'set', index: 0, path: ['docs'], value: ['The Landing'] }]);
  });

  it('drops the step when every row is left out', () => {
    const c = card([
      step({
        tool: 'synopsis.fill',
        params: { docs: ['The Landing'] },
        preview: { rows: [{ doc: 'The Landing', action: 'replace', synopsis: 'New.', previous: 'Old.' }] },
      }),
    ]);
    expect(editsForLeftOut(c, new Set(['0:0']))).toEqual([{ op: 'drop', index: 0 }]);
  });
});
