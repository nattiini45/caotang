// @vitest-environment jsdom

import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { RailTab } from '../src/components/shell/regions.js';
import type { CenterMode } from '../src/components/Binder.js';
import { memoryDb } from './support/session.js';
import { desktopRegions, projectNamed, setupDesktop } from './window-desktop-kit.js';

vi.mock('../src/components/shell/modern/page-content.js', () => ({ PageContent: () => null }));

/**
 * A view or a sidebar tab asked for by the workspace opens its window (window-manager.md §5.7, W-4): each request is its own, so the
 * timeline that stays chosen never takes the front from a tab asked for later, and closing the Timeline window leaves the timeline, so
 * the next request opens it again.
 */

const state = projectNamed('Harbour');
const VIEWS = { corkboard: null, timeline: null, pictures: null, codex: null, findings: null, activity: null, trace: null };

let setCenter: ReturnType<typeof vi.fn>;
let setRail: ReturnType<typeof vi.fn>;
beforeEach(() => {
  setCenter = vi.fn();
  setRail = vi.fn();
});

const desktop = setupDesktop(() => memoryDb());
const draw = (rail: RailTab, center: CenterMode) => desktop.draw(desktopRegions(state, { rail, center, setRail, setCenter }, VIEWS));
const { win } = desktop;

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
