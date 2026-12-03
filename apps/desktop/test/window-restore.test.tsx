// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nProvider } from '@lingui/react';
import { i18n } from '@lingui/core';
import { createEmptyManifest, createProjectState } from '@caotang/store';
import { emptyLayout, reduceLayout, serialiseLayout } from '@caotang/windows';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { setActiveAppDb, type AppDb } from '../src/app/app-db.js';
import { closeSceneInfo, openSceneInfo, setSceneInfoDocked } from '../src/components/shell/modern/scene-info-store.js';
import { layoutKey } from '../src/components/shell/windows/layout-store.js';
import { WindowedDesktop } from '../src/components/shell/windows/window-manager.js';
import type { ShellRegions } from '../src/components/shell/regions.js';

vi.mock('../src/components/shell/modern/page-content.js', () => ({ PageContent: () => null }));

/** The restore of a saved layout (window-manager.md §8): the first arrangement, the taskbar while it loads, and a restore that lands late. */

const DESKTOP = { w: 1400, h: 800 };
const state = createProjectState(createEmptyManifest('Harbour', new Date('2026-11-11T19:00:00Z'), { locale: 'en-US' }));
const id = state.manifest.project.id;

let rows: Map<string, unknown>;
let gate: Promise<void>;
let open: () => void;
const db = {
  get: async (key: string) => {
    await gate;
    return rows.get(key);
  },
  put: async (key: string, value: unknown) => void rows.set(key, value),
  list: async () => [],
  delete: async (key: string) => void rows.delete(key),
} as unknown as AppDb;

let setAgentOpen: ReturnType<typeof vi.fn>;
const regions = (): ShellRegions =>
  ({
    actions: [], agentWindow: null, binder: null, binderFooter: null, inspector: null, projectName: 'Harbour', saveState: null,
    search: { state, activeDocId: null },
    view: { rail: 'binder', center: 'editor', agentOpen: false, setAgentOpen },
  }) as unknown as ShellRegions;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  i18n.loadAndActivate({ locale: 'en', messages: {} });
  rows = new Map();
  gate = new Promise((resolve) => {
    open = resolve;
  });
  setAgentOpen = vi.fn();
  setActiveAppDb(db);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(DESKTOP.w);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(DESKTOP.h);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setActiveAppDb(null);
  closeSceneInfo();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const draw = () =>
  act(() => root.render(<I18nProvider i18n={i18n}><WindowedDesktop regions={regions()} view={'write' as never} notices={null} palette={null} /></I18nProvider>));
const rect = (kind: string) => {
  const el = host.querySelector<HTMLElement>(`[data-testid="wm-window-${kind}"]`)!;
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
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-wm-taskbar] button')];
  expect(buttons.length).toBeGreaterThan(0);
  expect(buttons.every((b) => b.disabled || b.getAttribute('aria-disabled') === 'true')).toBe(true);
  await act(async () => open());
  expect(host.querySelector<HTMLButtonElement>('[data-wm-taskbar] button')!.disabled).toBe(false);
});

it('a restore that lands after the desktop has gone changes nothing', async () => {
  const withAgent = reduceLayout(emptyLayout(), { type: 'open', kind: 'agent', key: 'main', rect: { x: 900, y: 16, w: 380, h: 700 } }, { desktop: DESKTOP });
  rows.set(layoutKey(id), { layout: serialiseLayout(withAgent), desktop: DESKTOP });
  await draw();
  act(() => root.render(null));
  await act(async () => open());
  expect(setAgentOpen).not.toHaveBeenCalled();
});
