import { describe, expect, it } from 'vitest';

import { emptyLayout, openInto, reduceLayout, tabDropIndex, type Layout, type Size } from '../src/index.js';

const env = { desktop: { w: 1600, h: 900 } satisfies Size };

describe('tabDropIndex', () => {
  const middles = [100, 200, 300];
  it('counts the tabs before the pointer, left to right', () => {
    expect(tabDropIndex(middles, 50, 'ltr')).toBe(0);
    expect(tabDropIndex(middles, 150, 'ltr')).toBe(1);
    expect(tabDropIndex(middles, 250, 'ltr')).toBe(2);
    expect(tabDropIndex(middles, 900, 'ltr')).toBe(3);
  });
  it('reads the strip from the right on a right-to-left desktop', () => {
    expect(tabDropIndex([300, 200, 100], 350, 'rtl')).toBe(0);
    expect(tabDropIndex([300, 200, 100], 250, 'rtl')).toBe(1);
    expect(tabDropIndex([300, 200, 100], 10, 'rtl')).toBe(3);
  });
  it('lands at the start of an empty strip', () => {
    expect(tabDropIndex([], 500, 'ltr')).toBe(0);
  });
});

describe('openInto', () => {
  const withPage = (): Layout => reduceLayout(emptyLayout(), { type: 'openDocument', node: 'page' }, env);

  it('replaces the placeholder with the first document opened into its window', () => {
    const next = openInto(withPage(), 'a', { placeholder: 'page' }, env);
    expect(next.windows).toHaveLength(1);
    expect(next.windows[0]!.doc).toEqual({ tabs: ['a'], active: 'a' });
  });

  it('keeps the placeholder when the document goes to a new window', () => {
    const next = openInto(withPage(), 'a', { placeholder: 'page', newWindow: true }, env);
    expect(next.windows.map((w) => w.doc?.tabs)).toEqual([['page'], ['a']]);
    expect(next.focused).toBe(next.windows[1]!.id);
  });

  it('adds later documents as tabs beside the active one', () => {
    let layout = openInto(withPage(), 'a', { placeholder: 'page' }, env);
    layout = openInto(layout, 'b', { placeholder: 'page' }, env);
    layout = openInto(layout, 'c', { placeholder: 'page' }, env);
    expect(layout.windows[0]!.doc).toEqual({ tabs: ['a', 'b', 'c'], active: 'c' });
  });

  it('activates a document that is already open instead of opening it twice (W10)', () => {
    let layout = openInto(withPage(), 'a', { placeholder: 'page' }, env);
    layout = openInto(layout, 'b', { placeholder: 'page', newWindow: true }, env);
    const again = openInto(layout, 'a', { placeholder: 'page', newWindow: true }, env);
    expect(again.windows).toHaveLength(2);
    expect(again.focused).toBe(again.windows[0]!.id);
  });

  it('returns the same layout when nothing changes', () => {
    const layout = openInto(withPage(), 'a', { placeholder: 'page' }, env);
    expect(openInto(layout, 'a', { placeholder: 'page' }, env)).toBe(layout);
  });
});
