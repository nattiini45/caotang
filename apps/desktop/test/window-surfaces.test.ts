import { describe, expect, it } from 'vitest';

import { DESKTOP_KINDS, initialLayout, keepsWindow, kindOfCenter, kindOfRail, taskbarOrder, windowOf } from '../src/components/shell/windows/surfaces.js';

/** The windowed desktop's surfaces (window-manager.md §3.1, W-4): its kinds, the restore's keep rule, and the taskbar's order. */

describe('the desktop surfaces', () => {
  it('lists every kind of W-4 once, views first and the agent last, without settings and projects', () => {
    expect(DESKTOP_KINDS).toEqual(['document', 'board', 'timeline', 'codex', 'pictures', 'binder', 'inspector', 'findings', 'activity', 'trace', 'agent']);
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
