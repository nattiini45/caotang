// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdTabInDialog, tabbableElements } from '../src/components/modal-focus.js';

function press(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, cancelable: true, ...init });
}

describe('the modal dialog focus cycle (#919)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(() => ({ length: 1 }) as unknown as DOMRectList);
    document.body.innerHTML = '<dialog open><button type="button" id="first">First</button><button type="button" id="middle">Middle</button><button type="button" id="last">Last</button></dialog>';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  const parts = (): { dialog: HTMLDialogElement; first: HTMLButtonElement; middle: HTMLButtonElement; last: HTMLButtonElement } => ({
    dialog: document.querySelector('dialog') as HTMLDialogElement,
    first: document.querySelector('#first') as HTMLButtonElement,
    middle: document.querySelector('#middle') as HTMLButtonElement,
    last: document.querySelector('#last') as HTMLButtonElement,
  });

  it('wraps Tab from the last control to the first, and Shift+Tab back', () => {
    const { dialog, first, last } = parts();
    last.focus();
    const forward = press('Tab');
    expect(holdTabInDialog(dialog, forward)).toBe(true);
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    const backward = press('Tab', { shiftKey: true });
    expect(holdTabInDialog(dialog, backward)).toBe(true);
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it('leaves Tab inside the middle and modified Tab keys alone', () => {
    const { dialog, middle } = parts();
    middle.focus();
    expect(holdTabInDialog(dialog, press('Tab'))).toBe(false);
    expect(document.activeElement).toBe(middle);
    expect(holdTabInDialog(dialog, press('Tab', { ctrlKey: true }))).toBe(false);
    expect(document.activeElement).toBe(middle);
  });

  it('orders positive tab indexes before the DOM-order stops', () => {
    const { dialog, first, middle, last } = parts();
    first.tabIndex = 2;
    middle.tabIndex = 1;
    last.tabIndex = 0;
    expect(tabbableElements(dialog)).toEqual([middle, first, last]);
  });

  it('skips hidden, disabled and negative-tabindex stops', () => {
    const { dialog, first, middle, last } = parts();
    first.tabIndex = -1;
    middle.hidden = true;
    last.disabled = true;
    dialog.insertAdjacentHTML('beforeend', '<button type="button" id="usable">Usable</button>');
    expect(tabbableElements(dialog).map((element) => element.id)).toEqual(['usable']);
  });
});
