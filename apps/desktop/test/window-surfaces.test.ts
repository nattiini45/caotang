import { describe, expect, it } from 'vitest';

import { emptyLayout, reduceLayout } from '@caotang/windows';

import {
  DESKTOP_KINDS,
  goneWindows,
  initialLayout,
  keepsWindow,
  kindOfCenter,
  kindOfRail,
  pinnedOf,
  pinnedWindow,
  pinAction,
  taskbarOrder,
  windowOf,
} from '../src/components/shell/windows/surfaces.js';

/** The windowed desktop's surfaces (window-manager.md §3.1, W-4): its kinds, the restore's keep rule, and the taskbar's order. */

describe('the desktop surfaces', () => {
  it('lists every kind of W-4 once, views first and the agent last, without settings and projects', () => {
    expect(DESKTOP_KINDS).toEqual(['document', 'board', 'timeline', 'codex', 'pictures', 'sources', 'binder', 'inspector', 'findings', 'activity', 'trace', 'agent']);
  });

  it('gives each kind one window id, and documents their first window', () => {
    expect(windowOf('board')).toBe('board:main');
    expect(windowOf('codex')).toBe('codex:main');
    expect(windowOf('document')).toBe('document:1');
  });

  it('keeps every desktop kind on restore under its own id, and drops other kinds and stray ids', () => {
    expect(keepsWindow({ id: 'board:main', kind: 'board' })).toBe(true);
    expect(keepsWindow({ id: 'codex:main', kind: 'codex' })).toBe(true);
    expect(keepsWindow({ id: 'findings:main', kind: 'findings' })).toBe(true);
    expect(keepsWindow({ id: 'document:7', kind: 'document' })).toBe(true);
    expect(keepsWindow({ id: 'board:folder-1', kind: 'board' })).toBe(false);
    expect(keepsWindow({ id: 'settings:main', kind: 'settings' })).toBe(false);
    expect(keepsWindow({ id: 'projects:main', kind: 'projects' })).toBe(false);
  });

  it('maps a centre view and a sidebar tab chosen elsewhere to their window', () => {
    expect(kindOfCenter('corkboard')).toBe('board');
    expect(kindOfCenter('timeline')).toBe('timeline');
    expect(kindOfCenter('pictures')).toBe('pictures');
    expect(kindOfCenter('sources')).toBe('sources');
    expect(kindOfCenter('editor')).toBeNull();
    expect(kindOfRail('codex')).toBe('codex');
    expect(kindOfRail('findings')).toBe('findings');
    expect(kindOfRail('binder')).toBeNull();
  });

  it('orders the taskbar: pinned kinds with every document window, then open windows in Start order', () => {
    expect(taskbarOrder([]).map((e) => e.id)).toEqual(['binder:main', 'document:1', 'inspector:main', 'agent:main']);
    const open = [
      { id: 'trace:main', kind: 'trace' as const },
      { id: 'document:1', kind: 'document' as const },
      { id: 'board:main', kind: 'board' as const },
      { id: 'document:2', kind: 'document' as const },
    ];
    expect(taskbarOrder(open).map((e) => e.id)).toEqual(['binder:main', 'document:1', 'document:2', 'inspector:main', 'agent:main', 'board:main', 'trace:main']);
  });
});

describe('a window per codex entry and per board folder (#1011)', () => {
  const exists = { entry: (id: string) => id === 'e_ship', folder: (id: string) => id === 'n_part' || id === 'manuscript' };
  const desktop = { w: 1440, h: 900 };

  it('names a pinned window by its entry or folder, beside the one window that follows the selection', () => {
    expect(pinnedWindow('codex', 'e_ship')).toBe('codex:e_ship');
    expect(pinnedWindow('board', 'n_part')).toBe('board:n_part');
    expect(pinnedOf({ id: 'codex:e_ship', kind: 'codex' })).toEqual({ kind: 'codex', key: 'e_ship' });
    expect(pinnedOf({ id: 'board:n_part', kind: 'board' })).toEqual({ kind: 'board', key: 'n_part' });
    expect(pinnedOf({ id: 'codex:main', kind: 'codex' })).toBeNull();
    expect(pinnedOf({ id: 'document:2', kind: 'document' })).toBeNull();
  });

  it('opens a pinned window once: a second open of the same entry or folder focuses it and restores it', () => {
    let l = reduceLayout(emptyLayout(), pinAction('codex', 'e_ship'), { desktop });
    l = reduceLayout(l, pinAction('board', 'n_part'), { desktop });
    l = reduceLayout(l, { type: 'minimise', id: 'codex:e_ship' }, { desktop });
    const again = reduceLayout(l, pinAction('codex', 'e_ship'), { desktop });
    expect(again.windows.map((w) => w.id)).toEqual(['codex:e_ship', 'board:n_part']);
    expect(again.focused).toBe('codex:e_ship');
    expect(again.windows.find((w) => w.id === 'codex:e_ship')?.state).toBe('normal');
  });

  it('keeps a pinned window on restore only while its entry or folder exists', () => {
    expect(keepsWindow({ id: 'codex:e_ship', kind: 'codex' }, exists)).toBe(true);
    expect(keepsWindow({ id: 'codex:e_gone', kind: 'codex' }, exists)).toBe(false);
    expect(keepsWindow({ id: 'board:n_part', kind: 'board' }, exists)).toBe(true);
    expect(keepsWindow({ id: 'board:n_gone', kind: 'board' }, exists)).toBe(false);
    expect(keepsWindow({ id: 'board:main', kind: 'board' }, exists)).toBe(true);
    expect(keepsWindow({ id: 'timeline:n_part', kind: 'timeline' }, exists)).toBe(false);
  });

  it('names the open pinned windows whose entry or folder is gone, so the desktop closes them', () => {
    const open = [
      { id: 'codex:main', kind: 'codex' as const },
      { id: 'codex:e_ship', kind: 'codex' as const },
      { id: 'codex:e_gone', kind: 'codex' as const },
      { id: 'board:n_gone', kind: 'board' as const },
      { id: 'board:n_part', kind: 'board' as const },
    ];
    expect(goneWindows(open, exists)).toEqual(['codex:e_gone', 'board:n_gone']);
  });

  it('lists pinned windows on the taskbar after the window of their kind, in open order', () => {
    const open = [
      { id: 'codex:e_b', kind: 'codex' as const },
      { id: 'board:n_part', kind: 'board' as const },
      { id: 'codex:main', kind: 'codex' as const },
      { id: 'codex:e_a', kind: 'codex' as const },
    ];
    expect(taskbarOrder(open).map((e) => e.id)).toEqual([
      'binder:main',
      'document:1',
      'inspector:main',
      'agent:main',
      'board:n_part',
      'codex:main',
      'codex:e_b',
      'codex:e_a',
    ]);
  });
});

describe('the first arrangement (#998)', () => {
  const rect = (l: ReturnType<typeof initialLayout>, id: string) => l.windows.find((w) => w.id === id)!.rect;

  it('keeps the page beside the agent at the narrowest windowed width, never over it', () => {
    for (const w of [960, 1024, 1280, 1440]) {
      const l = initialLayout({ w, h: 700 }, true, false);
      const page = rect(l, 'document:1');
      const agent = rect(l, 'agent:main');
      expect(page.x + page.w, `at ${w} px`).toBeLessThanOrEqual(agent.x);
      expect(page.w).toBeGreaterThanOrEqual(360);
    }
  });

  it('puts the page right after the binder when there is room', () => {
    const l = initialLayout({ w: 1440, h: 900 }, true, false);
    expect(rect(l, 'document:1').x).toBe(rect(l, 'binder:main').x + rect(l, 'binder:main').w + 16);
  });
});
