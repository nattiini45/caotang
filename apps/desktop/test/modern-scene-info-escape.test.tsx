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
import { FocusMode } from '../src/components/shell/modern/focus-mode.js';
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

/** The regions focus mode reads: the view with the rails hidden, and the action that leaves the mode. */
function hidingRegions(): ShellRegions {
  return {
    ...regions(),
    view: { hideRails: true, narrow: false },
    actions: [{ id: 'focus', label: 'Leave focus mode', hint: '', run: () => undefined }],
  } as unknown as ShellRegions;
}

/**
 * Scene info open on the synopsis inside a stage that focus mode has faded, with the field focused. `order` says which of the two
 * window listeners is registered first: focus mode's, or Scene info's own.
 */
async function faded(order: 'focus-first' | 'info-first'): Promise<HTMLElement> {
  const focus = <FocusMode regions={hidingRegions()} pageId="modern-page" />;
  const info = <SceneInfo regions={regions()} pageId="modern-page" railsHidden />;
  await view.render(
    <div className="modern-stage">
      {order === 'focus-first' ? focus : info}
      {order === 'focus-first' ? info : focus}
    </div>,
  );
  act(() => openSceneInfo({ focus: 'synopsis' }));
  const stage = view.host.querySelector<HTMLElement>('.modern-stage');
  const panel = view.host.querySelector<HTMLElement>('#modern-scene-info');
  if (stage === null || panel === null) throw new Error('Scene info did not open');
  expect(stage.dataset['focus']).toBe('hidden');
  panel.querySelector<HTMLElement>('#inspector-synopsis')?.focus();
  return panel;
}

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

  it('leaves it open to a turn\u2019s rewind menu that is open, from its actions and from its toggle', async () => {
    await opened();
    const menu = document.createElement('div');
    menu.className = 'turn-menu';
    const toggle = document.createElement('button');
    toggle.className = 'turn-menu-toggle';
    toggle.setAttribute('aria-expanded', 'true');
    const panel = document.createElement('div');
    panel.className = 'turn-menu-panel';
    panel.setAttribute('role', 'group');
    const item = document.createElement('button');
    panel.append(item);
    menu.append(toggle, panel);
    view.host.append(menu);
    const fromItem = escape(item);
    expect(sceneInfoState().open).toBe(true);
    expect(fromItem.defaultPrevented).toBe(false);
    const fromToggle = escape(toggle);
    expect(sceneInfoState().open).toBe(true);
    expect(fromToggle.defaultPrevented).toBe(false);
  });

  it('closes it from a turn\u2019s rewind menu that is closed, which has no Escape of its own', async () => {
    await opened();
    const menu = document.createElement('div');
    menu.className = 'turn-menu';
    const toggle = document.createElement('button');
    toggle.className = 'turn-menu-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    menu.append(toggle);
    view.host.append(menu);
    const event = escape(toggle);
    expect(sceneInfoState().open).toBe(false);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves it open to the daily-target form', async () => {
    await opened();
    const form = document.createElement('form');
    form.className = 'target-quick-set';
    const input = document.createElement('input');
    form.append(input);
    view.host.append(form);
    input.focus();
    const event = escape(input);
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

  it('leaves it open to a menu that is open, with the focus on the control that opened it', async () => {
    await opened();
    const opener = document.createElement('button');
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const item = document.createElement('button');
    item.setAttribute('role', 'menuitem');
    menu.append(item);
    view.host.append(opener, menu);
    opener.focus();
    const event = escape(opener);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    // Closed, the menu is out of the page, and the popover answers again.
    menu.remove();
    escape(opener);
    expect(sceneInfoState().open).toBe(false);
  });

  it('leaves it open to a glass popover that is open, wherever the focus is', async () => {
    await opened();
    const opener = document.createElement('button');
    const popover = document.createElement('div');
    popover.className = 'modern-popover';
    view.host.append(opener, popover);
    opener.focus();
    const event = escape(opener);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('closes it while a glass popover is only shrinking back, which is inert and has no key left to answer', async () => {
    await opened();
    // The popover stays in the page, inert, for its exit animation, with the menu inside it; focus is back on its opener.
    const opener = document.createElement('button');
    const popover = document.createElement('div');
    popover.className = 'modern-popover';
    popover.setAttribute('inert', '');
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    popover.append(menu);
    view.host.append(opener, popover);
    opener.focus();
    const event = escape(opener);
    expect(sceneInfoState().open).toBe(false);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves it open to a menu that is open beside a glass popover that is shrinking back', async () => {
    await opened();
    const opener = document.createElement('button');
    const closing = document.createElement('div');
    closing.className = 'modern-popover';
    closing.setAttribute('inert', '');
    const open = document.createElement('div');
    open.setAttribute('role', 'menu');
    view.host.append(opener, closing, open);
    opener.focus();
    const event = escape(opener);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves it open to a surface that marks itself as an Escape owner', async () => {
    await opened();
    const form = document.createElement('form');
    form.setAttribute('data-escape-owner', '');
    const input = document.createElement('input');
    form.append(input);
    view.host.append(form);
    input.focus();
    const event = escape(input);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves it open to the agent\u2019s Sessions popover while it is open, from its trigger, from inside it and from elsewhere', async () => {
    await opened();
    const wrap = document.createElement('div');
    wrap.className = 'agent-sessions';
    wrap.dataset['open'] = 'true';
    const trigger = document.createElement('button');
    trigger.className = 'agent-session-trigger';
    const content = document.createElement('div');
    content.className = 'agent-sessions-content';
    const action = document.createElement('button');
    content.append(action);
    wrap.append(trigger, content);
    const page = document.createElement('button');
    view.host.append(wrap, page);
    for (const target of [trigger, action, page]) {
      const event = escape(target);
      expect(sceneInfoState().open).toBe(true);
      expect(event.defaultPrevented).toBe(false);
    }
    // Closed, it has no Escape of its own, and the popover answers.
    wrap.dataset['open'] = 'false';
    const event = escape(trigger);
    expect(sceneInfoState().open).toBe(false);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['a queued message being edited', 'input', 'agent-chip-edit'],
    ['an inline rename', 'input', 'inline-text'],
  ])('leaves it open to %s', async (_name, tag, className) => {
    await opened();
    const field = document.createElement(tag);
    field.className = className;
    view.host.append(field);
    field.focus();
    const event = escape(field);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves it open to the timeline\u2019s change panel while it is open', async () => {
    await opened();
    const panel = document.createElement('div');
    panel.id = 'tl-changes-panel';
    const button = document.createElement('button');
    panel.append(button);
    view.host.append(panel);
    button.focus();
    const event = escape(button);
    expect(sceneInfoState().open).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('answers an outside Escape while focus mode has not drawn its faded chrome yet', async () => {
    // The rails are hidden but focus mode's chunk has not loaded: nothing is faded, so the key is the popover's own.
    await opened({ railsHidden: true });
    (document.activeElement as HTMLElement | null)?.blur();
    const event = escape(document.body);
    expect(sceneInfoState().open).toBe(false);
    expect(event.defaultPrevented).toBe(true);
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

describe('Scene info and focus mode', () => {
  it.each(['focus-first', 'info-first'] as const)(
    'leaves it open to the Escape that brings the faded chrome back, from inside it (%s)',
    async (order) => {
      const panel = await faded(order);
      const field = panel.querySelector<HTMLElement>('#inspector-synopsis');
      if (field === null) throw new Error('The synopsis field is missing');
      let blurred = false;
      field.addEventListener('blur', () => {
        blurred = true;
      });
      const event = escape(field);
      expect(sceneInfoState().open).toBe(true);
      expect(event.defaultPrevented).toBe(false);
      expect(blurred).toBe(false);
      expect(view.host.querySelector('.modern-stage')?.getAttribute('data-focus')).toBe('shown');
      // Shown again, the panel answers the next Escape itself: the field commits and it closes.
      escape(field);
      expect(blurred).toBe(true);
      expect(sceneInfoState().open).toBe(false);
    },
  );

  it.each(['focus-first', 'info-first'] as const)(
    'leaves it open to the Escape that brings the faded chrome back, from outside it, and answers the next one (%s)',
    async (order) => {
      await faded(order);
      (document.activeElement as HTMLElement | null)?.blur();
      const event = escape(document.body);
      expect(sceneInfoState().open).toBe(true);
      expect(event.defaultPrevented).toBe(false);
      expect(view.host.querySelector('.modern-stage')?.getAttribute('data-focus')).toBe('shown');
      // Shown again, the popover answers the next Escape itself, still in focus mode.
      const next = escape(document.body);
      expect(sceneInfoState().open).toBe(false);
      expect(next.defaultPrevented).toBe(true);
    },
  );

  it('answers Escape inside it once focus mode has shown the chrome again', async () => {
    const panel = await faded('focus-first');
    const field = panel.querySelector<HTMLElement>('#inspector-synopsis');
    if (field === null) throw new Error('The synopsis field is missing');
    // A key outside a text field shows the chrome (§8.8); shown, the panel's Escape is its own again.
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(view.host.querySelector('.modern-stage')?.getAttribute('data-focus')).toBe('shown');
    const event = escape(field);
    expect(sceneInfoState().open).toBe(false);
    expect(event.defaultPrevented).toBe(true);
  });
});
