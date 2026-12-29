// @vitest-environment jsdom
/**
 * Scene info's Escape (modern-interface.md §8.2, §8.11): it closes the popover wherever the focus is, not only from inside it. Focus
 * moves into the panel a frame after it opens, so an Escape pressed before that used to be lost and the popover stayed over the page
 * (which is what the WebKit Modern gate's walk, pressing Escape as soon as the panel shows, ran into).
 */

import { act } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import type { ShellRegions } from '../src/components/shell/regions.js';
import { SceneInfo } from '../src/components/shell/modern/scene-info.js';
import { openSceneInfo, resetSceneInfo, sceneInfoState, setSceneInfoDocked } from '../src/components/shell/modern/scene-info-store.js';
import { setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();

/** The regions Scene info reads: the inspector with its synopsis field, Progress, and the view. */
function regions(): ShellRegions {
  return {
    projectName: 'Harbour',
    actions: [],
    view: { hideRails: false, narrow: false },
    inspector: <textarea id="inspector-synopsis" />,
    sceneFindings: [],
    showInFindings: () => undefined,
    saveState: null,
    progress: { target: { words: 0, goal: 0 }, setTarget: () => undefined, saveState: 'saved', saveWords: null, exportBackup: () => undefined },
  } as unknown as ShellRegions;
}

beforeEach(() => {
  localStorage.clear();
  resetSceneInfo();
  setSceneInfoDocked(false);
});

const view = setupView({ id: 'root', stubs: ['matchMedia', 'resizeObserver', 'layout'] });

/** An Escape key press on `target`, as the browser delivers it. */
function escape(target: EventTarget): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
}

/** Scene info open on the synopsis and drawn in the view. */
async function opened(): Promise<HTMLElement> {
  await view.render(<SceneInfo regions={regions()} pageId="modern-page" />);
  act(() => openSceneInfo({ focus: 'synopsis' }));
  const panel = view.host.querySelector<HTMLElement>('#modern-scene-info');
  if (panel === null) throw new Error('Scene info did not open');
  return panel;
}

describe("Scene info's Escape", () => {
  it('closes it when the focus has not moved into it yet', async () => {
    await opened();
    // Focus goes into the panel in an effect, a frame after it opens; a writer's Escape can come first.
    (document.activeElement as HTMLElement | null)?.blur();
    escape(document.body);
    expect(sceneInfoState().open).toBe(false);
    expect(view.host.querySelector('#modern-scene-info')).toBeNull();
  });

  it('closes it from the opener, where focus has gone back to', async () => {
    await opened();
    const opener = document.createElement('button');
    view.host.append(opener);
    opener.focus();
    escape(opener);
    expect(sceneInfoState().open).toBe(false);
    expect(view.host.querySelector('#modern-scene-info')).toBeNull();
  });

  it('still closes from inside, through the panel\u2019s own handler', async () => {
    const panel = await opened();
    const field = panel.querySelector<HTMLElement>('#inspector-synopsis');
    field?.focus();
    escape(field ?? panel);
    expect(sceneInfoState().open).toBe(false);
  });

  it('leaves it open to a modal dialog that answers its own Escape', async () => {
    await opened();
    const dialog = document.createElement('dialog');
    dialog.open = true;
    const button = document.createElement('button');
    dialog.append(button);
    document.body.append(dialog);
    escape(button);
    expect(sceneInfoState().open).toBe(true);
    dialog.remove();
  });

  it('leaves it open to a menu that answers its own Escape', async () => {
    await opened();
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const item = document.createElement('button');
    item.setAttribute('role', 'menuitem');
    menu.append(item);
    view.host.append(menu);
    escape(item);
    expect(sceneInfoState().open).toBe(true);
  });

  it('leaves it open, and the key, when it is docked', async () => {
    await opened();
    act(() => setSceneInfoDocked(true));
    (document.activeElement as HTMLElement | null)?.blur();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      document.body.dispatchEvent(event);
    });
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    expect(view.host.querySelector('#modern-scene-info')).not.toBeNull();
  });
});
