// @vitest-environment jsdom

import { act, useContext } from 'react';
import { i18n } from '@lingui/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { PageShown } from '../src/components/page-shown.js';
import { WindowedDesktop } from '../src/components/shell/windows/window-manager.js';
import type { ShellRegions } from '../src/components/shell/regions.js';
import { setupView } from './support/dom.js';
import { projectFixture } from './support/project.js';

vi.mock('../src/components/shell/modern/page-content.js', () => ({
  PageContent: () => <span data-testid="page-probe" data-shown={String(useContext(PageShown))} />,
}));

/** The editor counts itself on screen only while its window is open and not minimised, so a hidden draft is never "read". */

const state = projectFixture({ name: 'Harbour', now: new Date('2026-11-11T19:00:00Z'), locale: 'en-US' });
const regions = {
  actions: [], agentWindow: null, binder: null, binderFooter: null, inspector: null, projectName: 'Harbour', saveState: null,
  search: { state, activeDocId: null },
  view: { rail: 'binder', center: 'editor', agentOpen: false, setAgentOpen: () => undefined },
} as unknown as ShellRegions;

beforeEach(() => {
  i18n.loadAndActivate({ locale: 'en', messages: {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const view = setupView({ stubs: ['resizeObserver'] });
const shown = () => view.host.querySelector('[data-testid="page-probe"]')?.getAttribute('data-shown');
const button = (name: string) => [...view.host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name)!;

it('the page counts as shown only while its window is open and not minimised', async () => {
  await view.render(<WindowedDesktop regions={regions} view={'write' as never} notices={null} palette={null} />);
  // The tab strip is a chunk of its own (window-manager.md §5.6), so the page arrives once it has loaded.
  await vi.waitFor(() => expect(shown()).toBe('true'));
  await act(async () => button('Minimise Harbour').click());
  expect(shown()).toBe('false');
  await act(async () => [...view.host.querySelectorAll('[data-wm-taskbar] button')].find((b) => b.textContent?.includes('Harbour'))!.click());
  expect(shown()).toBe('true');
  // Closing a document window unmounts its editor (window-manager.md §5.3, §5.6): nothing is left mounted to count as shown.
  await act(async () => button('Close Harbour').click());
  expect(shown()).toBeUndefined();
});
