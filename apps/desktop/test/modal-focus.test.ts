// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdTabInDialog, installDialogTabCycling, tabbableElements } from '../src/components/modal-focus.js';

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

  it('wraps from a programmatically focused stop outside the tab order', () => {
    const { dialog, first, last } = parts();
    last.insertAdjacentHTML('afterend', '<div id="row" tabindex="-1">row</div>');
    const row = dialog.querySelector<HTMLElement>('#row')!;
    row.focus();
    const event = press('Tab');
    expect(holdTabInDialog(dialog, event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
  });

  it('keeps focus cycling when the active stop is an SVG element', () => {
    const { dialog, first, last } = parts();
    first.insertAdjacentHTML('beforebegin', '<svg id="icon" tabindex="0"></svg>');
    const icon = dialog.querySelector<SVGElement>('#icon')!;
    icon.focus();
    expect(document.activeElement).toBe(icon);
    expect(holdTabInDialog(dialog, press('Tab', { shiftKey: true }))).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it('focuses an empty dialog itself as the boundary fallback', () => {
    document.body.innerHTML = '<dialog open></dialog>';
    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    dialog.tabIndex = -1;
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    const event = press('Tab');
    expect(holdTabInDialog(dialog, event)).toBe(true);
    expect(document.activeElement).toBe(dialog);
  });

  it('keeps only the checked radio of a group in the tab order', () => {
    const { dialog } = parts();
    dialog.insertAdjacentHTML('afterbegin', '<input type="radio" name="choice" id="one"><input type="radio" name="choice" id="two" checked>');
    expect(tabbableElements(dialog).map((element) => element.id)).toEqual(['two', 'first', 'middle', 'last']);
  });

  it('handles a dialog opened outside the shared Modal component through the document listener', () => {
    const { first, last } = parts();
    const release = installDialogTabCycling(document);
    try {
      last.focus();
      const event = press('Tab', { bubbles: true });
      last.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(first);
    } finally {
      release();
    }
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
