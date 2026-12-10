// @vitest-environment jsdom

import { act } from 'react';
import { emptyLayout, reduceLayout, serialiseLayout } from '@caotang/windows';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AppDb } from '../src/app/app-db.js';
import { closeSceneInfo, openSceneInfo, setSceneInfoDocked } from '../src/components/shell/modern/scene-info-store.js';
import { layoutKey } from '../src/components/shell/windows/layout-store.js';
import { memoryDb } from './support/session.js';
import { DESKTOP, desktopRegions, projectNamed, setupDesktop } from './window-desktop-kit.js';

vi.mock('../src/components/shell/modern/page-content.js', () => ({ PageContent: () => null }));

/** The restore of a saved layout (window-manager.md §8): the first arrangement, the taskbar while it loads, and a restore that lands late. */

const state = projectNamed('Harbour');
const id = state.manifest.project.id;

let rows: Map<string, unknown>;
let gate: Promise<void>;
let open: () => void;
let setAgentOpen: ReturnType<typeof vi.fn>;

beforeEach(() => {
  gate = new Promise((resolve) => {
    open = resolve;
  });
  setAgentOpen = vi.fn();
});
afterEach(() => closeSceneInfo());

/** The app database, whose reads wait for the case to `open` them. */
function gatedDb(): AppDb {
  const db = memoryDb();
  rows = db.rows;
  return {
    ...db,
    async get(key: string) {
      await gate;
      return db.get(key);
    },
  } as AppDb;
}

const desktop = setupDesktop(gatedDb);
const draw = () => desktop.draw(desktopRegions(state, { setAgentOpen }));
const rect = (kind: string) => {
  const el = desktop.win(kind)!;
  const read = (name: string) => parseFloat(el.style.getPropertyValue(name));
  return { x: read('--wm-x'), w: read('--wm-w') };
};

it('the first arrangement puts a docked Scene info beside the page, not over it', async () => {
  setSceneInfoDocked(true);
  openSceneInfo();
  await draw();
  await act(async () => open());
  const page = rect('document');
  const info = rect('inspector');
  expect(info.x).toBeGreaterThanOrEqual(page.x + page.w);
  expect(info.x + info.w).toBeLessThanOrEqual(DESKTOP.w);
});

it('the taskbar waits for the layout instead of dropping a click', async () => {
  await draw();
  const buttons = [...desktop.host.querySelectorAll<HTMLButtonElement>('[data-wm-taskbar] button')];
  expect(buttons.length).toBeGreaterThan(0);
  expect(buttons.every((b) => b.disabled || b.getAttribute('aria-disabled') === 'true')).toBe(true);
  await act(async () => open());
  expect(desktop.host.querySelector<HTMLButtonElement>('[data-wm-taskbar] button')!.disabled).toBe(false);
});

it('a restore that lands after the desktop has gone changes nothing', async () => {
  const withAgent = reduceLayout(emptyLayout(), { type: 'open', kind: 'agent', key: 'main', rect: { x: 900, y: 16, w: 380, h: 700 } }, { desktop: DESKTOP });
  rows.set(layoutKey(id), { layout: serialiseLayout(withAgent), desktop: DESKTOP });
  await draw();
  await desktop.unmount();
  await act(async () => open());
  expect(setAgentOpen).not.toHaveBeenCalled();
});
