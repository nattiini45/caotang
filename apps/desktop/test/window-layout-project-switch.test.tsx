// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nProvider } from '@lingui/react';
import { i18n } from '@lingui/core';
import { createEmptyManifest, createProjectState } from '@caotang/store';
import { emptyLayout, parseLayout, reduceLayout, serialiseLayout } from '@caotang/windows';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { setActiveAppDb, type AppDb } from '../src/app/app-db.js';
import { layoutKey } from '../src/components/shell/windows/layout-store.js';
import { WindowedDesktop } from '../src/components/shell/windows/window-manager.js';
import type { ShellRegions } from '../src/components/shell/regions.js';

vi.mock('../src/components/shell/modern/page-content.js', () => ({ PageContent: () => null }));

/** Opening another project in place keeps the shell mounted; its layout must never be saved under the other project (window-manager.md §8). */

const DESKTOP = { w: 1400, h: 800 };
const stateA = createProjectState(createEmptyManifest('Harbour', new Date('2026-11-11T19:00:00Z'), { locale: 'en-US' }));
const stateB = createProjectState(createEmptyManifest('Lighthouse', new Date('2026-11-11T19:00:00Z'), { locale: 'en-US' }));
const idA = stateA.manifest.project.id;
const idB = stateB.manifest.project.id;
const storedB = {
  layout: serialiseLayout(reduceLayout(emptyLayout(), { type: 'open', kind: 'binder', key: 'main', rect: { x: 700, y: 40, w: 320, h: 500 } }, { desktop: DESKTOP })),
  desktop: DESKTOP,
};

const rows = new Map<string, unknown>();
const db = {
  get: async (key: string) => rows.get(key),
  put: async (key: string, value: unknown) => void rows.set(key, value),
  list: async () => [],
  delete: async (key: string) => void rows.delete(key),
} as unknown as AppDb;

function regionsFor(state: typeof stateA): ShellRegions {
  return {
    actions: [], agentWindow: null, binder: null, binderFooter: null, inspector: null, projectName: state.manifest.project.name, saveState: null,
    search: { state, activeDocId: null },
    view: { rail: 'binder', center: 'editor', agentOpen: false, setAgentOpen: () => undefined },
  } as unknown as ShellRegions;
}

let host: HTMLDivElement;
let root: Root;
const settle = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  i18n.loadAndActivate({ locale: 'en', messages: {} });
  rows.clear();
  rows.set(layoutKey(idB), storedB);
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const draw = (state: typeof stateA) =>
  act(() => root.render(<I18nProvider i18n={i18n}><WindowedDesktop regions={regionsFor(state)} view={'write' as never} notices={null} palette={null} /></I18nProvider>));

it('opening another project in place keeps its saved layout and saves the first one under its own key', async () => {
  await draw(stateA);
  await settle(20);
  expect(host.querySelector('[data-testid="wm-window-document"]')).not.toBeNull();

  await draw(stateB);
  await settle(700);

  expect(rows.get(layoutKey(idB))).toEqual(storedB);
  const savedA = rows.get(layoutKey(idA)) as { layout: string } | undefined;
  expect(savedA).toBeDefined();
  expect(parseLayout(savedA!.layout)?.windows.some((w) => w.kind === 'document')).toBe(true);
});
