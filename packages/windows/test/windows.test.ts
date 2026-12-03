import { checkMachine } from '@caotang/machine/testing';
import { describe, expect, it } from 'vitest';

import {
  EDITOR_CAP,
  PRESETS,
  SNAP_ZONES,
  clampRect,
  emptyLayout,
  migrateLayout,
  mountedDocuments,
  parseLayout,
  pruneLayout,
  reduceLayout,
  scaleRect,
  serialiseLayout,
  snapToEdges,
  toPhysical,
  windowLifecycle,
  zoneAt,
  zoneRect,
  type Layout,
  type Size,
  type WindowAction,
  type WindowLifecycle,
  type WindowLifecycleEvent,
} from '../src/index.js';

const DESKTOP: Size = { w: 1600, h: 900 };
const env = { desktop: DESKTOP };
const run = (actions: WindowAction[], from: Layout = emptyLayout(), desktop: Size = DESKTOP): Layout =>
  actions.reduce((l, a) => reduceLayout(l, a, { desktop }), from);
const win = (l: Layout, id: string) => l.windows.find((w) => w.id === id)!;
const tabsOf = (l: Layout) => l.windows.filter((w) => w.doc).map((w) => [w.id, w.doc!.tabs, w.doc!.active]);

describe('opening and focus', () => {
  it('opens a surface once and focuses it again on a second open', () => {
    const l = run([
      { type: 'open', kind: 'binder', key: 'main' },
      { type: 'open', kind: 'codex', key: 'list' },
      { type: 'open', kind: 'binder', key: 'main' },
    ]);
    expect(l.windows.map((w) => w.id)).toEqual(['binder:main', 'codex:list']);
    expect(l.focused).toBe('binder:main');
    expect(win(l, 'binder:main').z).toBeGreaterThan(win(l, 'codex:list').z);
  });

  it('keeps DOM order by open order and renumbers z to 1..n', () => {
    const l = run([
      { type: 'open', kind: 'binder', key: 'a' },
      { type: 'open', kind: 'codex', key: 'b' },
      { type: 'open', kind: 'timeline', key: 'c' },
      { type: 'focus', id: 'binder:a' },
    ]);
    expect(l.windows.map((w) => w.id)).toEqual(['binder:a', 'codex:b', 'timeline:c']);
    expect(l.windows.map((w) => w.z)).toEqual([3, 1, 2]);
  });

  it('cascades new windows and clamps them to the minimum size', () => {
    const l = run([{ type: 'open', kind: 'agent', key: 'p', rect: { x: 10, y: 10, w: 50, h: 50 } }]);
    expect(win(l, 'agent:p').rect).toEqual({ x: 10, y: 10, w: 320, h: 320 });
    const two = run([
      { type: 'open', kind: 'binder', key: 'a' },
      { type: 'open', kind: 'codex', key: 'b' },
    ]);
    expect(win(two, 'codex:b').rect.x - win(two, 'binder:a').rect.x).toBe(32);
  });

  it('a repeated maximise keeps the snap zone a restore returns to', () => {
    const l = run([
      { type: 'open', kind: 'binder', key: 'a' },
      { type: 'snap', id: 'binder:a', zone: 'start-half' },
      { type: 'maximise', id: 'binder:a' },
      { type: 'maximise', id: 'binder:a' },
      { type: 'restore', id: 'binder:a' },
    ]);
    expect(win(l, 'binder:a').state).toBe('snapped');
    expect(win(l, 'binder:a').snap).toBe('start-half');
  });

  it('cycles windows by recency and skips minimised ones', () => {
    let l = run([
      { type: 'open', kind: 'binder', key: 'a' },
      { type: 'open', kind: 'codex', key: 'b' },
      { type: 'open', kind: 'timeline', key: 'c' },
    ]);
    l = run([{ type: 'cycle', direction: 1 }], l);
    expect(l.focused).toBe('codex:b');
    l = run([{ type: 'cycle', direction: -1 }], l);
    expect(l.focused).toBe('timeline:c');
    l = run([{ type: 'minimise', id: 'timeline:c' }, { type: 'cycle', direction: 1 }], l);
    expect(l.focused).toBe('binder:a');
    expect(run([{ type: 'cycle', direction: 1 }], emptyLayout())).toEqual(emptyLayout());
  });

  it('a minimised window ignores move, resize and snap until it is restored', () => {
    const l = run([
      { type: 'open', kind: 'binder', key: 'a' },
      { type: 'minimise', id: 'binder:a' },
    ]);
    for (const action of [
      { type: 'move', id: 'binder:a', x: 200, y: 200 },
      { type: 'resize', id: 'binder:a', rect: { x: 0, y: 0, w: 500, h: 500 } },
      { type: 'snap', id: 'binder:a', zone: 'start-half' },
    ] as WindowAction[]) {
      expect(run([action], l)).toBe(l);
    }
  });

  it('repeated forward cycling reaches every window, and backward undoes it', () => {
    let l = run([
      { type: 'open', kind: 'binder', key: 'a' },
      { type: 'open', kind: 'codex', key: 'b' },
      { type: 'open', kind: 'timeline', key: 'c' },
      { type: 'open', kind: 'inspector', key: 'd' },
    ]);
    const forward: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      l = run([{ type: 'cycle', direction: 1 }], l);
      forward.push(l.focused!);
    }
    expect(forward).toEqual(['timeline:c', 'codex:b', 'binder:a', 'inspector:d']);
    const backward: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      l = run([{ type: 'cycle', direction: -1 }], l);
      backward.push(l.focused!);
    }
    expect(backward).toEqual(['binder:a', 'codex:b', 'timeline:c']);
  });

  it('cycles past an always-on-top window that sits above the focused one', () => {
    let l = run([
      { type: 'open', kind: 'agent', key: 'p' },
      { type: 'alwaysOnTop', id: 'agent:p', on: true },
      { type: 'open', kind: 'binder', key: 'a' },
      { type: 'open', kind: 'codex', key: 'b' },
    ]);
    expect(l.focused).toBe('codex:b');
    l = run([{ type: 'cycle', direction: 1 }], l);
    expect(l.focused).toBe('binder:a');
    l = run([{ type: 'cycle', direction: -1 }], l);
    expect(l.focused).toBe('agent:p');
  });

  it('returns the identical layout for actions that change nothing', () => {
    const l = run([{ type: 'open', kind: 'binder', key: 'a' }]);
    for (const a of [
      { type: 'focus', id: 'nope' },
      { type: 'close', id: 'nope' },
      { type: 'minimise', id: 'nope' },
      { type: 'restore', id: 'nope' },
      { type: 'maximise', id: 'nope' },
      { type: 'toggleMaximise', id: 'nope' },
      { type: 'snap', id: 'nope', zone: 'start-half' },
      { type: 'move', id: 'nope', x: 0, y: 0 },
      { type: 'resize', id: 'nope', rect: { x: 0, y: 0, w: 1, h: 1 } },
      { type: 'alwaysOnTop', id: 'binder:a', on: true },
      { type: 'activateTab', node: 'x' },
      { type: 'closeTab', node: 'x' },
      { type: 'moveTab', node: 'x', index: 0 },
      { type: 'detachTab', node: 'x' },
      { type: 'attachTab', node: 'x', target: 'binder:a' },
      { type: 'focus', id: 'binder:a' },
    ] as WindowAction[]) {
      expect(reduceLayout(l, a, env)).toBe(l);
    }
  });

  it('returns the identical layout when an action repeats the state a window already has', () => {
    const base = run([
      { type: 'open', kind: 'binder', key: 'a', rect: { x: 40, y: 40, w: 400, h: 300 } },
      { type: 'open', kind: 'inspector', key: 'b' },
    ]);
    const maximised = run([{ type: 'maximise', id: 'inspector:b' }], base);
    const snapped = run([{ type: 'snap', id: 'inspector:b', zone: 'end-half' }], base);
    const moved = run([{ type: 'focus', id: 'binder:a' }], base);
    for (const [l, a] of [
      [maximised, { type: 'maximise', id: 'inspector:b' }],
      [snapped, { type: 'snap', id: 'inspector:b', zone: 'end-half' }],
      [moved, { type: 'move', id: 'binder:a', x: 40, y: 40 }],
      [moved, { type: 'resize', id: 'binder:a', rect: { x: 40, y: 40, w: 400, h: 300 } }],
      [snapped, { type: 'viewport', from: DESKTOP }],
    ] as [Layout, WindowAction][]) {
      expect(reduceLayout(l, a, env)).toBe(l);
    }
  });
});

describe('minimise, restore, maximise, close', () => {
  const base = () =>
    run([
      { type: 'open', kind: 'binder', key: 'a', rect: { x: 100, y: 100, w: 400, h: 300 } },
      { type: 'open', kind: 'codex', key: 'b' },
    ]);

  it('minimises and moves focus to the next window, then to nothing', () => {
    let l = run([{ type: 'minimise', id: 'codex:b' }], base());
    expect(win(l, 'codex:b')).toMatchObject({ state: 'minimised', minimisedFrom: 'normal' });
    expect(l.focused).toBe('binder:a');
    l = run([{ type: 'minimise', id: 'binder:a' }], l);
    expect(l.focused).toBeUndefined();
    expect(run([{ type: 'minimise', id: 'binder:a' }], l)).toBe(l);
  });

  it('restores a minimised window to the state it had, on top', () => {
    const l = run([
      { type: 'maximise', id: 'binder:a' },
      { type: 'minimise', id: 'binder:a' },
      { type: 'restore', id: 'binder:a' },
    ], base());
    expect(win(l, 'binder:a')).toMatchObject({ state: 'maximised', rect: { x: 0, y: 0, ...DESKTOP } });
    expect(win(l, 'binder:a').minimisedFrom).toBeUndefined();
    expect(l.focused).toBe('binder:a');
  });

  it('restores a snapped window from minimised to its zone, and focus on a minimised window restores it', () => {
    const l = run([
      { type: 'snap', id: 'binder:a', zone: 'end-half' },
      { type: 'minimise', id: 'binder:a' },
      { type: 'focus', id: 'binder:a' },
    ], base());
    expect(win(l, 'binder:a')).toMatchObject({ state: 'snapped', snap: 'end-half', rect: zoneRect('end-half', DESKTOP) });
  });

  it('maximise and restore round-trip the rect, and toggle does both', () => {
    let l = run([{ type: 'toggleMaximise', id: 'binder:a' }], base());
    expect(win(l, 'binder:a')).toMatchObject({ state: 'maximised', restoreRect: { x: 100, y: 100, w: 400, h: 300 } });
    l = run([{ type: 'toggleMaximise', id: 'binder:a' }], l);
    expect(win(l, 'binder:a')).toMatchObject({ state: 'normal', rect: { x: 100, y: 100, w: 400, h: 300 } });
    expect(win(l, 'binder:a').restoreRect).toBeUndefined();
    expect(run([{ type: 'restore', id: 'binder:a' }], l).focused).toBe('binder:a');
  });

  it('restores a maximised snapped window to its zone, then to the rect it had before the snap', () => {
    let l = run([
      { type: 'snap', id: 'binder:a', zone: 'start-half' },
      { type: 'maximise', id: 'binder:a' },
    ], base());
    expect(win(l, 'binder:a')).toMatchObject({ state: 'maximised', snap: 'start-half' });
    l = run([{ type: 'restore', id: 'binder:a' }], l);
    expect(win(l, 'binder:a')).toMatchObject({ state: 'snapped', snap: 'start-half', rect: zoneRect('start-half', DESKTOP) });
    l = run([{ type: 'restore', id: 'binder:a' }], l);
    expect(win(l, 'binder:a')).toMatchObject({ state: 'normal', rect: { x: 100, y: 100, w: 400, h: 300 } });
  });

  it('closes a window, clears the preset and focuses the next one', () => {
    const l = run([{ type: 'preset', preset: 'side-by-side' }, { type: 'close', id: 'binder:a' }], base());
    expect(l.windows.map((w) => w.id)).toEqual(['codex:b']);
    expect(l.focused).toBe('codex:b');
    expect(l.preset).toBeUndefined();
  });
});

describe('move, resize, snap', () => {
  const base = () => run([{ type: 'open', kind: 'binder', key: 'a', rect: { x: 100, y: 100, w: 400, h: 300 } }]);

  it('moves within the desktop and keeps the title bar reachable', () => {
    expect(win(run([{ type: 'move', id: 'binder:a', x: 300, y: 200 }], base()), 'binder:a').rect).toEqual({ x: 300, y: 200, w: 400, h: 300 });
    expect(win(run([{ type: 'move', id: 'binder:a', x: -5000, y: -40 }], base()), 'binder:a').rect).toEqual({ x: 48 - 400, y: 0, w: 400, h: 300 });
    expect(win(run([{ type: 'move', id: 'binder:a', x: 5000, y: 5000 }], base()), 'binder:a').rect).toEqual({ x: 1600 - 48, y: 900 - 32, w: 400, h: 300 });
  });

  it('a move out of a snap or maximise leaves it at the restore size', () => {
    const l = run([{ type: 'snap', id: 'binder:a', zone: 'start-half' }, { type: 'preset', preset: 'cascade' }, { type: 'snap', id: 'binder:a', zone: 'start-half' }, { type: 'move', id: 'binder:a', x: 10, y: 20 }], base());
    expect(win(l, 'binder:a')).toMatchObject({ state: 'normal', rect: { x: 10, y: 20 } });
    expect(win(l, 'binder:a').snap).toBeUndefined();
    expect(l.preset).toBeUndefined();
  });

  it('resizes and clamps to the minimum and to the desktop', () => {
    expect(win(run([{ type: 'resize', id: 'binder:a', rect: { x: 0, y: 0, w: 10, h: 10 } }], base()), 'binder:a').rect).toEqual({ x: 0, y: 0, w: 280, h: 200 });
    expect(win(run([{ type: 'resize', id: 'binder:a', rect: { x: 0, y: 0, w: 9000, h: 9000 } }], base()), 'binder:a').rect).toEqual({ x: 0, y: 0, ...DESKTOP });
  });

  it.each(SNAP_ZONES)('snaps to %s and records the restore rect', (zone) => {
    const l = run([{ type: 'snap', id: 'binder:a', zone }], base());
    expect(win(l, 'binder:a')).toMatchObject({ state: 'snapped', snap: zone, rect: zoneRect(zone, DESKTOP), restoreRect: { x: 100, y: 100, w: 400, h: 300 } });
  });
});

describe('zones and geometry', () => {
  it('tiles the desktop exactly with halves, thirds and quarters', () => {
    for (const d of [DESKTOP, { w: 1001, h: 701 }, { w: 1279, h: 777 }]) {
      const [a, b] = [zoneRect('start-half', d), zoneRect('end-half', d)];
      expect(a.x + a.w).toBe(b.x);
      expect(b.x + b.w).toBe(d.w);
      const [t1, t2, t3] = [zoneRect('start-third', d), zoneRect('middle-third', d), zoneRect('end-third', d)];
      expect([t1.x + t1.w, t2.x + t2.w, t3.x + t3.w]).toEqual([t2.x, t3.x, d.w]);
      expect(zoneRect('top-start', d).h + zoneRect('bottom-start', d).h).toBe(d.h);
      expect(zoneRect('start-main', d).w + zoneRect('end-side', d).w).toBe(d.w);
    }
  });

  it('offers zones at the edges and corners, mirrored in right-to-left', () => {
    expect(zoneAt(0, 400, DESKTOP, 'ltr')).toBe('start-half');
    expect(zoneAt(1600, 400, DESKTOP, 'ltr')).toBe('end-half');
    expect(zoneAt(0, 400, DESKTOP, 'rtl')).toBe('end-half');
    expect(zoneAt(1600, 400, DESKTOP, 'rtl')).toBe('start-half');
    expect(zoneAt(800, 0, DESKTOP, 'ltr')).toBe('maximise');
    expect(zoneAt(800, 900, DESKTOP, 'ltr')).toBeNull();
    expect(zoneAt(800, 400, DESKTOP, 'ltr')).toBeNull();
    expect(zoneAt(0, 0, DESKTOP, 'ltr')).toBe('top-start');
    expect(zoneAt(20, 0, DESKTOP, 'rtl')).toBe('top-end');
    expect(zoneAt(1600, 900, DESKTOP, 'ltr')).toBe('bottom-end');
    expect(zoneAt(1580, 900, DESKTOP, 'rtl')).toBe('bottom-start');
  });

  it('mirrors logical rects to physical ones in right-to-left only', () => {
    const r = zoneRect('start-third', DESKTOP);
    expect(toPhysical(r, DESKTOP, 'ltr')).toBe(r);
    expect(toPhysical(r, DESKTOP, 'rtl')).toEqual({ ...r, x: DESKTOP.w - r.w });
    expect(toPhysical(toPhysical(r, DESKTOP, 'rtl'), DESKTOP, 'rtl')).toEqual(r);
  });

  it('snaps a dragged rect to desktop and window edges within 12 px', () => {
    expect(snapToEdges({ x: 10, y: 7, w: 100, h: 100 }, DESKTOP, [])).toEqual({ x: 0, y: 0, w: 100, h: 100 });
    expect(snapToEdges({ x: 1488, y: 300, w: 100, h: 100 }, DESKTOP, [])).toEqual({ x: 1500, y: 300, w: 100, h: 100 });
    expect(snapToEdges({ x: 505, y: 300, w: 100, h: 100 }, DESKTOP, [{ x: 100, y: 100, w: 400, h: 300 }]).x).toBe(500);
    expect(snapToEdges({ x: 530, y: 300, w: 100, h: 100 }, DESKTOP, [{ x: 100, y: 100, w: 400, h: 300 }]).x).toBe(530);
  });

  it('scales a rect to a smaller desktop and clamps it', () => {
    expect(scaleRect({ x: 800, y: 450, w: 800, h: 450 }, 'binder', DESKTOP, { w: 800, h: 450 })).toEqual({ x: 400, y: 225, w: 400, h: 225 });
    expect(clampRect({ x: 0, y: 0, w: 100, h: 100 }, 'document', { w: 300, h: 200 })).toEqual({ x: 0, y: 0, w: 360, h: 240 });
  });

  it('refits windows when the viewport changes', () => {
    const before = run([
      { type: 'open', kind: 'binder', key: 'a', rect: { x: 800, y: 400, w: 600, h: 400 } },
      { type: 'open', kind: 'codex', key: 'b' },
      { type: 'snap', id: 'codex:b', zone: 'end-half' },
      { type: 'open', kind: 'timeline', key: 'c' },
      { type: 'maximise', id: 'timeline:c' },
      { type: 'minimise', id: 'timeline:c' },
    ]);
    const small = { w: 800, h: 600 };
    const l = reduceLayout(before, { type: 'viewport', from: DESKTOP }, { desktop: small });
    expect(win(l, 'binder:a').rect).toEqual({ x: 400, y: 267, w: 300, h: 267 });
    expect(win(l, 'codex:b').rect).toEqual(zoneRect('end-half', small));
    expect(win(l, 'timeline:c').rect).toEqual({ x: 0, y: 0, ...small });
  });
});

describe('tabs in document windows (W3)', () => {
  it('opens binder documents as tabs in the focused document window, after the active tab', () => {
    const l = run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2' },
      { type: 'activateTab', node: 's1' },
      { type: 'openDocument', node: 's3' },
    ]);
    expect(tabsOf(l)).toEqual([['document:1', ['s1', 's3', 's2'], 's3']]);
    expect(l.focused).toBe('document:1');
  });

  it('opens into the most recently raised document window when another kind has focus', () => {
    const l = run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2', newWindow: true },
      { type: 'focus', id: 'document:1' },
      { type: 'open', kind: 'codex', key: 'list' },
      { type: 'openDocument', node: 's3' },
    ]);
    expect(tabsOf(l)).toEqual([
      ['document:1', ['s1', 's3'], 's3'],
      ['document:2', ['s2'], 's2'],
    ]);
  });

  it('a document is open in one tab only: opening it again activates and focuses it, restoring its window', () => {
    const l = run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2' },
      { type: 'openDocument', node: 's3', newWindow: true },
      { type: 'minimise', id: 'document:1' },
      { type: 'openDocument', node: 's1' },
    ]);
    expect(tabsOf(l)).toEqual([
      ['document:1', ['s1', 's2'], 's1'],
      ['document:2', ['s3'], 's3'],
    ]);
    expect(win(l, 'document:1').state).toBe('normal');
    expect(l.focused).toBe('document:1');
  });

  it('closing a tab activates its neighbour, and the last tab closes the window', () => {
    let l = run(['s1', 's2', 's3'].map((node) => ({ type: 'openDocument', node }) as WindowAction));
    l = run([{ type: 'activateTab', node: 's2' }, { type: 'closeTab', node: 's2' }], l);
    expect(tabsOf(l)).toEqual([['document:1', ['s1', 's3'], 's3']]);
    l = run([{ type: 'closeTab', node: 's3' }], l);
    expect(tabsOf(l)).toEqual([['document:1', ['s1'], 's1']]);
    l = run([{ type: 'closeTab', node: 's1' }], l);
    expect(l.windows).toEqual([]);
    expect(l.focused).toBeUndefined();
  });

  it('reorders tabs, clamping the index', () => {
    const l = run([
      ...['s1', 's2', 's3'].map((node) => ({ type: 'openDocument', node }) as WindowAction),
      { type: 'moveTab', node: 's3', index: 0 },
      { type: 'moveTab', node: 's1', index: 99 },
    ]);
    expect(tabsOf(l)).toEqual([['document:1', ['s3', 's2', 's1'], 's3']]);
  });

  it('drags a tab out into its own window at the drop point', () => {
    const l = run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2' },
      { type: 'detachTab', node: 's1', rect: { x: 700, y: 100, w: 600, h: 500 } },
    ]);
    expect(tabsOf(l)).toEqual([
      ['document:1', ['s2'], 's2'],
      ['document:2', ['s1'], 's1'],
    ]);
    expect(win(l, 'document:2').rect).toEqual({ x: 700, y: 100, w: 600, h: 500 });
    expect(l.focused).toBe('document:2');
  });

  it('detaching by keyboard offsets the new window from its source; a lone tab moves its window instead', () => {
    let l = run([
      { type: 'openDocument', node: 's1', rect: { x: 100, y: 100, w: 600, h: 500 } },
      { type: 'openDocument', node: 's2' },
      { type: 'detachTab', node: 's2' },
    ]);
    expect(win(l, 'document:2').rect).toEqual({ x: 132, y: 132, w: 600, h: 500 });
    const lone = run([{ type: 'detachTab', node: 's2' }], l);
    expect(win(lone, 'document:2').rect).toEqual({ x: 164, y: 164, w: 600, h: 500 });
    l = run([{ type: 'detachTab', node: 's2', rect: { x: 10, y: 10, w: 600, h: 500 } }], l);
    expect(win(l, 'document:2').rect).toMatchObject({ x: 10, y: 10 });
  });

  it('drops a tab onto another window’s strip, closing the emptied source', () => {
    const l = run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2', newWindow: true },
      { type: 'openDocument', node: 's3' },
      { type: 'attachTab', node: 's1', target: 'document:2', index: 1 },
    ]);
    expect(tabsOf(l)).toEqual([['document:2', ['s2', 's1', 's3'], 's1']]);
    expect(l.focused).toBe('document:2');
    expect(run([{ type: 'attachTab', node: 's1', target: 'document:2' }], l)).toBe(l);
  });

  it('mints new document window ids past the highest one in use', () => {
    const l = run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2', newWindow: true },
      { type: 'closeTab', node: 's1' },
      { type: 'openDocument', node: 's3', newWindow: true },
    ]);
    expect(l.windows.map((w) => w.id)).toEqual(['document:2', 'document:3']);
  });

  it('never reuses a document window id, even after the highest one closes or the layout is saved', () => {
    let l = run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2', newWindow: true },
      { type: 'closeTab', node: 's2' },
      { type: 'openDocument', node: 's3', newWindow: true },
    ]);
    expect(l.windows.map((w) => w.id)).toEqual(['document:1', 'document:3']);
    l = run([{ type: 'closeTab', node: 's3' }], parseLayout(serialiseLayout(l))!);
    l = run([{ type: 'openDocument', node: 's4', newWindow: true }], l);
    expect(l.windows.map((w) => w.id)).toEqual(['document:1', 'document:4']);
  });

  it('drops tabs of deleted documents', () => {
    const l = run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2' },
      { type: 'openDocument', node: 's3', newWindow: true },
      { type: 'removeNodes', nodes: ['s2', 's3'] },
    ]);
    expect(tabsOf(l)).toEqual([['document:1', ['s1'], 's1']]);
  });
});

describe('always on top', () => {
  it('keeps the agent above other windows when they are raised', () => {
    const l = run([
      { type: 'open', kind: 'agent', key: 'p' },
      { type: 'alwaysOnTop', id: 'agent:p', on: true },
      { type: 'open', kind: 'binder', key: 'a' },
      { type: 'focus', id: 'binder:a' },
    ]);
    expect(win(l, 'agent:p').z).toBeGreaterThan(win(l, 'binder:a').z);
    expect(l.focused).toBe('binder:a');
    expect(win(run([{ type: 'alwaysOnTop', id: 'agent:p', on: false }], l), 'agent:p').alwaysOnTop).toBeUndefined();
  });
});

describe('presets', () => {
  const desk = (w: number): Size => ({ w, h: 800 });
  const docs = (n: number, extra: WindowAction[] = []) =>
    [...Array.from({ length: n }, (_, i) => ({ type: 'openDocument', node: `s${i + 1}`, newWindow: true }) as WindowAction), ...extra];

  it.each([960, 1280, 1920])('side by side halves the two most recent documents at %i px', (w) => {
    const d = desk(w);
    const l = run([...docs(3), { type: 'open', kind: 'codex', key: 'list' }, { type: 'preset', preset: 'side-by-side' }], emptyLayout(), d);
    expect(win(l, 'document:3')).toMatchObject({ state: 'snapped', snap: 'start-half', rect: zoneRect('start-half', d) });
    expect(win(l, 'document:2')).toMatchObject({ state: 'snapped', snap: 'end-half' });
    expect(win(l, 'document:1').state).toBe('normal');
    expect(l).toMatchObject({ preset: 'side-by-side', focused: 'document:3' });
  });

  it.each([
    [960, ['start-half', 'end-half', undefined]],
    [1280, ['start-third', 'middle-third', 'end-third']],
    [1920, ['start-third', 'middle-third', 'end-third']],
  ])('three columns at %i px', (w, zones) => {
    const l = run([...docs(3), { type: 'preset', preset: 'three-columns' }], emptyLayout(), desk(w));
    expect(['document:3', 'document:2', 'document:1'].map((id) => win(l, id).snap)).toEqual(zones);
  });

  it('three columns with two documents falls back to side by side', () => {
    const l = run([...docs(2), { type: 'preset', preset: 'three-columns' }], emptyLayout(), desk(1920));
    expect(l.preset).toBe('side-by-side');
  });

  it.each([960, 1280, 1920])('grid quarters up to four windows, restoring minimised ones, at %i px', (w) => {
    const l = run([...docs(5), { type: 'minimise', id: 'document:4' }, { type: 'preset', preset: 'grid' }], emptyLayout(), desk(w));
    expect(['document:5', 'document:4', 'document:3', 'document:2'].map((id) => win(l, id).snap)).toEqual(['top-start', 'top-end', 'bottom-start', 'bottom-end']);
    expect(win(l, 'document:1').snap).toBeUndefined();
  });

  it('write + agent and write + reference split main and side', () => {
    const base = run([...docs(2), { type: 'open', kind: 'agent', key: 'p' }, { type: 'open', kind: 'codex', key: 'e1' }, { type: 'focus', id: 'document:1' }]);
    const wa = run([{ type: 'preset', preset: 'write-agent' }], base);
    expect([win(wa, 'document:1').snap, win(wa, 'agent:p').snap]).toEqual(['start-main', 'end-side']);
    const wr = run([{ type: 'preset', preset: 'write-reference' }], base);
    expect([win(wr, 'document:1').snap, win(wr, 'codex:e1').snap]).toEqual(['start-main', 'end-side']);
    expect(run([{ type: 'preset', preset: 'write-agent' }], run(docs(1)))).toEqual(run(docs(1)));
  });

  it('cascade offsets visible windows and single maximises the focused one', () => {
    const base = run([...docs(3), { type: 'minimise', id: 'document:2' }]);
    const c = run([{ type: 'preset', preset: 'cascade' }], base);
    expect(['document:1', 'document:3'].map((id) => win(c, id).rect.x)).toEqual([32, 64]);
    expect(win(c, 'document:2').state).toBe('minimised');
    const s = run([{ type: 'focus', id: 'document:1' }, { type: 'preset', preset: 'single' }], base);
    expect(s.windows.map((w) => w.state)).toEqual(['maximised', 'minimised', 'minimised']);
    expect(s).toMatchObject({ preset: 'single', focused: 'document:1' });
  });

  it.each(PRESETS)('%s on an empty desktop changes nothing', (preset) => {
    const l = emptyLayout();
    expect(reduceLayout(l, { type: 'preset', preset }, env)).toBe(l);
  });
});

describe('mounted editors (W9)', () => {
  it('keeps visible documents and the most recent minimised ones up to the cap', () => {
    let l = emptyLayout();
    for (let i = 1; i <= 8; i++) l = run([{ type: 'openDocument', node: `s${i}`, newWindow: true }], l);
    for (let i = 1; i <= 7; i++) l = run([{ type: 'minimise', id: `document:${i}` }], l);
    const mounted = mountedDocuments(l);
    expect(mounted.size).toBe(EDITOR_CAP);
    expect([...mounted].sort()).toEqual(['document:3', 'document:4', 'document:5', 'document:6', 'document:7', 'document:8']);
    expect(mountedDocuments(l, 1)).toEqual(new Set(['document:8']));
  });

  it('always mounts visible documents, even past the cap, and unloads only minimised ones', () => {
    let l = emptyLayout();
    for (let i = 1; i <= 8; i++) l = run([{ type: 'openDocument', node: `s${i}`, newWindow: true }], l);
    expect(mountedDocuments(l).size).toBe(8);
    l = run([{ type: 'minimise', id: 'document:1' }], l);
    expect(mountedDocuments(l).has('document:1')).toBe(false);
  });
});

describe('serialisation and migration', () => {
  const sample = () =>
    run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2' },
      { type: 'open', kind: 'agent', key: 'p' },
      { type: 'snap', id: 'agent:p', zone: 'end-side' },
      { type: 'minimise', id: 'agent:p' },
      { type: 'preset', preset: 'cascade' },
    ]);

  it('round-trips a layout', () => {
    const l = sample();
    expect(parseLayout(serialiseLayout(l))).toEqual(l);
  });

  it.each([
    ['not JSON', '{'],
    ['a newer version', JSON.stringify({ version: 2, windows: [], taskbar: { pinned: [] } })],
    ['no windows', JSON.stringify({ version: 1 })],
    ['an unknown kind', JSON.stringify({ version: 1, windows: [{ id: 'x:1', kind: 'x', key: '1', rect: { x: 0, y: 0, w: 1, h: 1 }, state: 'normal', z: 1 }] })],
    ['a bad rect', JSON.stringify({ version: 1, windows: [{ id: 'binder:1', kind: 'binder', key: '1', rect: { x: 0, y: 0, w: 'a', h: 1 }, state: 'normal', z: 1 }] })],
    ['a snapped window without a zone', JSON.stringify({ version: 1, windows: [{ id: 'binder:1', kind: 'binder', key: '1', rect: { x: 0, y: 0, w: 1, h: 1 }, state: 'snapped', z: 1 }] })],
    ['a document without tabs', JSON.stringify({ version: 1, windows: [{ id: 'document:1', kind: 'document', key: '1', rect: { x: 0, y: 0, w: 1, h: 1 }, state: 'normal', z: 1 }] })],
  ])('refuses %s', (_label, text) => {
    expect(parseLayout(text)).toBeNull();
  });

  it('refuses a window with a non-finite or negative z, or a rect without size', () => {
    const raw = JSON.parse(serialiseLayout(sample()));
    for (const patch of [{ z: Number.NaN }, { z: -1 }, { rect: { x: 0, y: 0, w: -400, h: 300 } }, { rect: { x: 0, y: 0, w: 300, h: 0 } }]) {
      expect(migrateLayout({ ...raw, windows: [{ ...raw.windows[0], ...patch }, ...raw.windows.slice(1)] })).toBeNull();
    }
  });

  it('refuses a repeated window id and a document open in two tabs', () => {
    const l = sample();
    const twice = { ...l, windows: [...l.windows, l.windows[0]] };
    expect(migrateLayout(JSON.parse(JSON.stringify(twice)))).toBeNull();
    const shared = JSON.parse(serialiseLayout(run([{ type: 'openDocument', node: 's3', newWindow: true }], l)));
    shared.windows[2].doc = { tabs: ['s1'], active: 's1' };
    expect(migrateLayout(shared)).toBeNull();
  });

  it('drops an unknown focus, preset and pinned kind instead of refusing', () => {
    const raw = JSON.parse(serialiseLayout(sample()));
    raw.focused = 'gone:1';
    raw.preset = 'spiral';
    raw.taskbar.pinned = ['binder', 'nope'];
    const l = migrateLayout(raw)!;
    expect(l.focused).toBeUndefined();
    expect(l.preset).toBeUndefined();
    expect(l.taskbar.pinned).toEqual(['binder']);
  });
});

describe('pruning a restored layout', () => {
  it('drops refused windows and deleted documents, counts them, and refocuses', () => {
    const l = run([
      { type: 'openDocument', node: 's1' },
      { type: 'openDocument', node: 's2' },
      { type: 'openDocument', node: 's3', newWindow: true },
      { type: 'open', kind: 'board', key: 'root' },
    ]);
    const { layout, dropped } = pruneLayout(l, (w) => w.kind !== 'board', (n) => n !== 's2' && n !== 's3');
    expect(dropped).toBe(3);
    expect(tabsOf(layout)).toEqual([['document:1', ['s1'], 's1']]);
    expect(layout.focused).toBe('document:1');
  });

  it('returns the layout untouched when everything is kept', () => {
    const l = run([{ type: 'openDocument', node: 's1' }]);
    expect(pruneLayout(l, () => true, () => true)).toEqual({ layout: l, dropped: 0 });
  });
});

describe('windows.window lifecycle', () => {
  it('agrees with its table for every state and event', () => {
    const states: WindowLifecycle[] = [
      { kind: 'opening', target: 'normal' },
      { kind: 'opening', target: 'maximised' },
      { kind: 'opening', target: 'snapped' },
      { kind: 'normal' },
      { kind: 'maximised' },
      { kind: 'snapped' },
      { kind: 'minimised' },
      { kind: 'closed' },
    ];
    const events: WindowLifecycleEvent[] = [
      { type: 'loaded' },
      { type: 'minimise' },
      { type: 'restore', to: 'normal' },
      { type: 'restore', to: 'maximised' },
      { type: 'restore', to: 'snapped' },
      { type: 'maximise' },
      { type: 'snap' },
      { type: 'move' },
      { type: 'close' },
    ];
    expect(checkMachine(windowLifecycle, { states, events })).toEqual([]);
  });

  it('ignores a chunk that loads after the window closed', () => {
    const closed = windowLifecycle.step({ kind: 'opening', target: 'normal' }, { type: 'close' });
    expect(windowLifecycle.step(closed, { type: 'loaded' })).toBe(closed);
  });
});
