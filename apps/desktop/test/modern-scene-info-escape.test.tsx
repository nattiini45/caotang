// @vitest-environment jsdom
/**
 * Scene info's Escape (modern-interface.md §8.2, §8.11): it closes the popover wherever the focus is, not only from inside it, and
 * leaves the key to whatever answers it first. Focus moves into the panel a frame after it opens, so an Escape pressed before that
 * used to be lost and the popover stayed over the page (which is what the WebKit Modern gate's walk, pressing Escape as soon as the
 * panel shows, ran into).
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

/**
 * An Escape key press on `target`, as the browser delivers it. `keyCode` is what an input method leaves behind for a key it processed
 * (app/ime.ts): 229, with `isComposing` already false in Safari.
 */
function escape(target: EventTarget, keyCode?: number): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  if (keyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: keyCode });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

/** Scene info open on the synopsis and drawn in the view. */
async function opened(props: { readonly railsHidden?: boolean } = {}): Promise<HTMLElement> {
  await view.render(<SceneInfo regions={regions()} pageId="modern-page" {...props} />);
  act(() => openSceneInfo({ focus: 'synopsis' }));
  const panel = view.host.querySelector<HTMLElement>('#modern-scene-info');
  if (panel === null) throw new Error('Scene info did not open');
  return panel;
}

describe("Scene info's Escape", () => {
  it('closes it when the focus has not moved into it yet, and spends the key', async () => {
    await opened();
    // Focus goes into the panel in an effect, a frame after it opens; a writer's Escape can come first.
    (document.activeElement as HTMLElement | null)?.blur();
    const event = escape(document.body);
    expect(sceneInfoState().open).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(view.host.querySelector('#modern-scene-info')).toBeNull();
  });

  it('closes it from the opener, where focus has gone back to, and spends the key', async () => {
    await opened();
    const opener = document.createElement('button');
    view.host.append(opener);
    opener.focus();
    const event = escape(opener);
    expect(sceneInfoState().open).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(view.host.querySelector('#modern-scene-info')).toBeNull();
  });

  it('spends the key, so a surface outside that reads it as answered stays put', async () => {
    await opened();
    (document.activeElement as HTMLElement | null)?.blur();
    let closed = false;
    const outside = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) closed = true;
    };
    window.addEventListener('keydown', outside);
    escape(document.body);
    window.removeEventListener('keydown', outside);
    expect(closed).toBe(false);
    expect(sceneInfoState().open).toBe(false);
  });

  it('still closes from inside, through the panel\u2019s own handler, which commits the field first', async () => {
    const panel = await opened();
    const field = panel.querySelector<HTMLElement>('#inspector-synopsis');
    if (field === null) throw new Error('The synopsis field is missing');
    let blurred = false;
    field.addEventListener('blur', () => {
      blurred = true;
    });
    field.focus();
    escape(field);
    expect(blurred).toBe(true);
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

  it('leaves it open to a list that answers its own Escape', async () => {
    await opened();
    const list = document.createElement('ul');
    list.setAttribute('role', 'listbox');
    const option = document.createElement('li');
    option.setAttribute('role', 'option');
    list.append(option);
    view.host.append(list);
    const event = escape(option);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves it open to a combobox whose list is open', async () => {
    await opened();
    const box = document.createElement('input');
    box.setAttribute('role', 'combobox');
    box.setAttribute('aria-expanded', 'true');
    view.host.append(box);
    box.focus();
    const event = escape(box);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves it open to a combobox whose popup is showing beside it', async () => {
    await opened();
    const wrap = document.createElement('div');
    const box = document.createElement('input');
    box.setAttribute('role', 'combobox');
    box.setAttribute('aria-expanded', 'false');
    const popup = document.createElement('div');
    popup.setAttribute('popover', 'manual');
    wrap.append(box, popup);
    view.host.append(wrap);
    box.focus();
    const event = escape(box);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves it open to a disclosure that has the key', async () => {
    await opened();
    const details = document.createElement('details');
    details.className = 'k-more';
    details.open = true;
    const summary = document.createElement('summary');
    const button = document.createElement('button');
    details.append(summary, button);
    view.host.append(details);
    button.focus();
    const event = escape(button);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves it open to a key an input method owns', async () => {
    await opened();
    const input = document.createElement('input');
    view.host.append(input);
    input.focus();
    const event = escape(input, 229);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves it open, and the key, while focus mode hides the rails', async () => {
    await opened({ railsHidden: true });
    (document.activeElement as HTMLElement | null)?.blur();
    const event = escape(document.body);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    expect(view.host.querySelector('#modern-scene-info')).not.toBeNull();
  });

  it('leaves it open, and the key, when it is docked', async () => {
    await opened();
    act(() => setSceneInfoDocked(true));
    (document.activeElement as HTMLElement | null)?.blur();
    const event = escape(document.body);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    expect(view.host.querySelector('#modern-scene-info')).not.toBeNull();
  });
});
