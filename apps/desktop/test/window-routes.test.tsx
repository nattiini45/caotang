// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nProvider } from '@lingui/react';
import { i18n } from '@lingui/core';
import { createEmptyManifest, createProjectState } from '@caotang/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { setActiveAppDb, type AppDb } from '../src/app/app-db.js';
import { WindowedDesktop } from '../src/components/shell/windows/window-manager.js';
import type { RailTab, ShellRegions } from '../src/components/shell/regions.js';
import type { CenterMode } from '../src/components/Binder.js';

vi.mock('../src/components/shell/modern/page-content.js', () => ({ PageContent: () => null }));

/**
 * A view or a sidebar tab asked for by the workspace opens its window (window-manager.md §5.7, W-4): each request is its own, so the
 * timeline that stays chosen never takes the front from a tab asked for later, and closing the Timeline window leaves the timeline, so
 * the next request opens it again.
 */

const DESKTOP = { w: 1400, h: 800 };
const state = createProjectState(createEmptyManifest('Harbour', new Date('2026-11-11T19:00:00Z'), { locale: 'en-US' }));
const db = { get: async () => undefined, put: async () => undefined, list: async () => [], delete: async () => undefined } as unknown as AppDb;

let host: HTMLDivElement;
let root: Root;
let setCenter: ReturnType<typeof vi.fn>;
let setRail: ReturnType<typeof vi.fn>;

const regions = (rail: RailTab, center: CenterMode): ShellRegions =>
  ({
    actions: [], agentWindow: null, binder: null, binderFooter: null, inspector: null, projectName: 'Harbour', saveState: null,
    corkboard: null, timeline: null, pictures: null, codex: null, findings: null, activity: null, trace: null,
    search: { state, activeDocId: null },
    view: { rail, center, setRail, setCenter, agentOpen: false, setAgentOpen: () => undefined },
  }) as unknown as ShellRegions;

const draw = (rail: RailTab, center: CenterMode) =>
  act(async () => root.render(<I18nProvider i18n={i18n}><WindowedDesktop regions={regions(rail, center)} view={'write' as never} notices={null} palette={null} /></I18nProvider>));
const win = (kind: string) => host.querySelector<HTMLElement>(`[data-testid="wm-window-${kind}"]`);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  i18n.loadAndActivate({ locale: 'en', messages: {} });
  setActiveAppDb(db);
  setCenter = vi.fn();
  setRail = vi.fn();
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

it('a tab asked for while the timeline stays chosen comes to the front, and the timeline does not take it back', async () => {
  await draw('binder', 'editor');
  await draw('binder', 'timeline');
  expect(win('timeline')?.hasAttribute('data-focused')).toBe(true);
  expect(setCenter).not.toHaveBeenCalled();
  await draw('findings', 'timeline');
  expect(win('findings')?.hasAttribute('data-focused')).toBe(true);
  expect(win('timeline')?.hasAttribute('data-focused')).toBe(false);
  expect(setRail).toHaveBeenCalledWith('binder');
  await draw('binder', 'timeline');
  expect(win('findings')?.hasAttribute('data-focused')).toBe(true);
});

it('closing the Timeline window leaves the timeline, so the next request opens it again', async () => {
  await draw('binder', 'editor');
  await draw('binder', 'timeline');
  act(() => win('timeline')!.querySelector<HTMLButtonElement>('button[aria-label="Close Timeline"]')!.click());
  expect(win('timeline')).toBeNull();
  expect(setCenter).toHaveBeenCalledWith('editor');
  await draw('binder', 'editor');
  await draw('binder', 'timeline');
  expect(win('timeline')).not.toBeNull();
});

it('a folder chosen brings an open Board forward and never opens one', async () => {
  await draw('binder', 'editor');
  await draw('binder', 'corkboard');
  expect(win('board')).toBeNull();
  expect(setCenter).toHaveBeenCalledWith('editor');
});
