import { describe, expect, it } from 'vitest';
import { emptyLayout, parseLayout, reduceLayout, serialiseLayout, type Layout } from '@caotang/windows';

import type { AppDb } from '../src/app/app-db.js';
import { HOME_KINDS, homeWindowOf, initialHomeLayout, keepsHomeWindow, openHome, restoreHomeLayout } from '../src/components/shell/windows/home-surfaces.js';
import { HOME, layoutKey, loadLayout, saveLayout } from '../src/components/shell/windows/layout-store.js';

/** The no-project desktop (window-manager.md §7, §8, W-5): its windows, its first arrangement, and its own saved layout. */

const desktop = { w: 1440, h: 800 };

function memoryDb(): AppDb {
  const rows = new Map<string, unknown>();
  return {
    get: async (key: string) => rows.get(key),
    put: async (key: string, value: unknown) => {
      rows.set(key, structuredClone(value));
    },
  } as unknown as AppDb;
}

describe('the no-project desktop', () => {
  it('has the Projects window and the home agent, one window each', () => {
    expect(HOME_KINDS).toEqual(['projects', 'agent']);
    expect(homeWindowOf('projects')).toBe('projects:main');
    expect(homeWindowOf('agent')).toBe('agent:home');
  });

  it('keeps only its own windows on restore, under their own ids', () => {
    expect(keepsHomeWindow({ id: 'projects:main', kind: 'projects' })).toBe(true);
    expect(keepsHomeWindow({ id: 'agent:home', kind: 'agent' })).toBe(true);
    expect(keepsHomeWindow({ id: 'agent:main', kind: 'agent' })).toBe(false);
    expect(keepsHomeWindow({ id: 'binder:main', kind: 'binder' })).toBe(false);
    expect(keepsHomeWindow({ id: 'document:1', kind: 'document' })).toBe(false);
  });

  it('opens Projects at the inline start and the agent beside it at the end, Projects in front', () => {
    const layout = initialHomeLayout(desktop);
    expect(layout.windows.map((w) => w.id)).toEqual(['agent:home', 'projects:main']);
    expect(layout.focused).toBe('projects:main');
    const [agent, projects] = layout.windows;
    expect(projects!.rect.x).toBeLessThan(agent!.rect.x);
    expect(projects!.rect.x + projects!.rect.w).toBeLessThanOrEqual(agent!.rect.x);
    expect(agent!.rect.x + agent!.rect.w).toBeLessThanOrEqual(desktop.w);
  });

  it('restores the first arrangement when nothing is saved', () => {
    expect(restoreHomeLayout(null, desktop)).toEqual({ layout: initialHomeLayout(desktop), dropped: 0 });
  });

  it('prunes windows the no-project desktop does not have, and counts them', () => {
    let saved: Layout = initialHomeLayout(desktop);
    saved = reduceLayout(saved, { type: 'open', kind: 'binder', key: 'main' }, { desktop });
    saved = reduceLayout(saved, { type: 'openDocument', node: 'scene-1' }, { desktop });
    const restored = restoreHomeLayout({ layout: saved, desktop }, desktop);
    expect(restored.dropped).toBe(2);
    expect(restored.layout.windows.map((w) => w.id).sort()).toEqual(['agent:home', 'projects:main']);
  });

  it('brings back a closed or minimised window as it was left, and scales to a smaller desktop', () => {
    let saved = initialHomeLayout(desktop);
    saved = reduceLayout(saved, { type: 'minimise', id: 'agent:home' }, { desktop });
    const small = { w: 1100, h: 700 };
    const restored = restoreHomeLayout({ layout: saved, desktop }, small).layout;
    expect(restored.windows.find((w) => w.id === 'agent:home')?.state).toBe('minimised');
    for (const w of restored.windows) expect(w.rect.x + 48).toBeLessThanOrEqual(small.w);
    const closed = reduceLayout(initialHomeLayout(desktop), { type: 'close', id: 'agent:home' }, { desktop });
    expect(restoreHomeLayout({ layout: closed, desktop }, desktop).layout.windows.map((w) => w.id)).toEqual(['projects:main']);
  });

  it('opens a closed home window again', () => {
    const reopened = reduceLayout(emptyLayout(), openHome('agent', desktop), { desktop });
    expect(reopened.windows[0]).toMatchObject({ id: 'agent:home', kind: 'agent', key: 'home' });
  });

  it('saves its layout per device under its own key, apart from every project', async () => {
    const db = memoryDb();
    expect(layoutKey(HOME)).toBe('windows.layout.home');
    expect(layoutKey('home')).toBe('windows.layout:home');
    const layout = reduceLayout(initialHomeLayout(desktop), { type: 'snap', id: 'projects:main', zone: 'start-half' }, { desktop });
    await saveLayout(HOME, { layout, desktop }, db);
    expect(await loadLayout('home', db)).toBeNull();
    const loaded = await loadLayout(HOME, db);
    expect(loaded?.desktop).toEqual(desktop);
    expect(serialiseLayout(loaded!.layout)).toBe(serialiseLayout(parseLayout(serialiseLayout(layout))!));
  });
});
