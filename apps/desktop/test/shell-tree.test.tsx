// @vitest-environment jsdom
/**
 * One workspace tree for both shells (modern-interface.md §4.1, #698): a live switch between the interfaces re-renders the
 * arrangement and never remounts the regions the manuscript scales with. These cases mount the real shell, switch it the way
 * Settings does, and ask for the same DOM nodes afterwards.
 */

import { act, type ReactNode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { applyInterface, currentInterface } from '../src/app/interface.js';
import { useInterface } from '../src/app/use-interface.js';
import type { ShellRegions } from '../src/components/shell/regions.js';
import { Shell } from '../src/components/shell/Shell.js';
import { setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();

/** A region that reads the interface as it renders, the way the binder's disclosures and the editor's parts do. */
function ShellReader(): ReactNode {
  const shell = useInterface();
  return <div data-testid="reader" data-shell={shell} />;
}

/** The regions `Workspace` hands a shell, with a marked element in each of the ones a switch must not remount. */
function regions(): ShellRegions {
  const view = {
    rail: 'binder',
    setRail: () => undefined,
    center: 'editor',
    setCenter: () => undefined,
    focusMode: false,
    hideRails: false,
    narrow: false,
    agentOpen: false,
    setAgentOpen: () => undefined,
    agentActivity: 'idle',
    openPanel: null,
    setPanel: () => undefined,
    overflow: null,
    openOverflow: () => undefined,
    closeOverflow: () => undefined,
    filterRequest: 0,
    binderChoice: 0,
    railRequest: 0,
    zoom: 'M',
    setZoom: () => undefined,
  };
  return {
    projectName: 'Harbour',
    actions: [],
    view,
    binder: (
      <>
        <div data-testid="binder" />
        <ShellReader />
      </>
    ),
    binderFooter: <div data-testid="binder-footer" />,
    minimap: [],
    codex: null,
    findings: null,
    findingsBadge: 0,
    sceneFindings: [],
    showInFindings: () => undefined,
    activity: null,
    trace: null,
    inspector: null,
    editor: <div data-testid="editor" />,
    corkboard: null,
    timeline: null,
    pictures: null,
    sources: null,
    media: null,
    agent: null,
    agentWindow: null,
    storageBanner: null,
    carriedBanner: null,
    status: null,
    saveState: null,
    create: { kinds: [], run: () => undefined },
    progress: { target: { words: 0, goal: 0 }, setTarget: () => undefined, saveState: 'saved', saveWords: null, exportBackup: () => undefined },
    search: { state: { manifest: { project: { name: 'Harbour' } }, nodes: new Map() }, activeDocId: null, openNode: () => undefined },
  } as unknown as ShellRegions;
}

beforeEach(async () => {
  localStorage.clear();
  await applyInterface('classic');
});

const view = setupView({ id: 'root', stubs: ['dialog', 'matchMedia', 'resizeObserver', 'layout'] });

describe('the one workspace tree', () => {
  it('keeps the frame, the rail, the binder, its footer, the editor and the centre mounted across a live switch', async () => {
    await view.render(<Shell regions={regions()} />);
    expect(currentInterface()).toBe('classic');
    const before = {
      frame: view.host.querySelector('[data-testid="shell"]'),
      panel: view.host.querySelector('#rail-panel'),
      binder: view.host.querySelector('[data-testid="binder"]'),
      footer: view.host.querySelector('[data-testid="binder-footer"]'),
      editor: view.host.querySelector('[data-testid="editor"]'),
      main: view.host.querySelector('main'),
    };
    for (const [name, node] of Object.entries(before)) expect(node, name).not.toBeNull();

    await act(async () => {
      await applyInterface('modern');
    });
    expect(currentInterface()).toBe('modern');
    // The hosts are the same elements; what changed is what they wear.
    expect(view.host.querySelector('main')?.id).toBe('modern-page');
    expect(view.host.querySelector('#rail-panel')?.className).toContain('modern-sidebar-panel');
    expect(view.host.querySelector('[data-testid="shell"]')).toBe(before.frame);
    expect(view.host.querySelector('#rail-panel')).toBe(before.panel);
    expect(view.host.querySelector('[data-testid="binder"]')).toBe(before.binder);
    expect(view.host.querySelector('[data-testid="binder-footer"]')).toBe(before.footer);
    expect(view.host.querySelector('[data-testid="editor"]')).toBe(before.editor);
    expect(view.host.querySelector('main')).toBe(before.main);

    await act(async () => {
      await applyInterface('classic');
    });
    expect(currentInterface()).toBe('classic');
    expect(view.host.querySelector('main')?.className).toBe('center');
    expect(view.host.querySelector('[data-testid="shell"]')).toBe(before.frame);
    expect(view.host.querySelector('#rail-panel')).toBe(before.panel);
    expect(view.host.querySelector('[data-testid="binder"]')).toBe(before.binder);
    expect(view.host.querySelector('[data-testid="binder-footer"]')).toBe(before.footer);
    expect(view.host.querySelector('[data-testid="editor"]')).toBe(before.editor);
    expect(view.host.querySelector('main')).toBe(before.main);
    // Loading Modern's chunk and laying it out takes longer than the suite's default case budget on a slow host.
  }, 30_000);

  it('lets a region that reads the interface read it again after a live switch, without remounting it', async () => {
    await view.render(<Shell regions={regions()} />);
    const reader = view.host.querySelector('[data-testid="reader"]');
    expect(reader?.getAttribute('data-shell')).toBe('classic');

    await act(async () => {
      await applyInterface('modern');
    });
    expect(view.host.querySelector('[data-testid="reader"]')).toBe(reader);
    expect(reader?.getAttribute('data-shell')).toBe('modern');

    await act(async () => {
      await applyInterface('classic');
    });
    expect(view.host.querySelector('[data-testid="reader"]')).toBe(reader);
    expect(reader?.getAttribute('data-shell')).toBe('classic');
  }, 30_000);
});
