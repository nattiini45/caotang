// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';

import { installOpenChordGuard } from '../src/app/open-chord-guard.js';

function key(type: 'keydown' | 'keyup', keyName: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent(type, { key: keyName, bubbles: true, cancelable: true, ...init });
}

function fixtures(): { row: HTMLElement; editor: HTMLElement; field: HTMLInputElement } {
  document.body.innerHTML = '<div id="row" tabindex="0">row</div><div id="editor" contenteditable="true" tabindex="0"></div><input id="field">';
  return {
    row: document.querySelector('#row') as HTMLElement,
    editor: document.querySelector('#editor') as HTMLElement,
    field: document.querySelector('#field') as HTMLInputElement,
  };
}

describe('the open chord repeat guard (#1005)', () => {
  let release: (() => void) | null = null;
  afterEach(() => {
    release?.();
    release = null;
    document.body.innerHTML = '';
  });

  it('swallows every repeat of the chord\'s Enter until Enter itself is released', () => {
    const { row, editor } = fixtures();
    release = installOpenChordGuard();
    let seen = 0;
    editor.addEventListener('keydown', () => { seen += 1; });

    row.dispatchEvent(key('keydown', 'Enter', { ctrlKey: true }));
    const repeat = key('keydown', 'Enter', { ctrlKey: true, repeat: true });
    editor.dispatchEvent(repeat);
    expect({ seen, defaultPrevented: repeat.defaultPrevented }).toEqual({ seen: 0, defaultPrevented: true });

    row.dispatchEvent(key('keyup', 'Control'));
    const plainRepeat = key('keydown', 'Enter', { repeat: true });
    editor.dispatchEvent(plainRepeat);
    expect({ seen, defaultPrevented: plainRepeat.defaultPrevented }).toEqual({ seen: 0, defaultPrevented: true });

    row.dispatchEvent(key('keyup', 'Enter'));
    const direct = key('keydown', 'Enter', { ctrlKey: true });
    editor.dispatchEvent(direct);
    expect({ seen, defaultPrevented: direct.defaultPrevented }).toEqual({ seen: 1, defaultPrevented: false });
  });

  it('does not arm for a chord typed inside a text field', () => {
    const { field, editor } = fixtures();
    release = installOpenChordGuard();
    let seen = 0;
    editor.addEventListener('keydown', () => { seen += 1; });

    field.dispatchEvent(key('keydown', 'Enter', { ctrlKey: true }));
    const direct = key('keydown', 'Enter', { ctrlKey: true });
    editor.dispatchEvent(direct);
    expect({ seen, defaultPrevented: direct.defaultPrevented }).toEqual({ seen: 1, defaultPrevented: false });
  });

  it('does not arm inside a modal dialog', () => {
    const { editor } = fixtures();
    document.body.insertAdjacentHTML('beforeend', '<dialog open><button type="button" id="button">Button</button></dialog>');
    const button = document.querySelector('#button') as HTMLButtonElement;
    release = installOpenChordGuard();
    let seen = 0;
    editor.addEventListener('keydown', () => { seen += 1; });

    button.dispatchEvent(key('keydown', 'Enter', { ctrlKey: true }));
    const direct = key('keydown', 'Enter', { ctrlKey: true });
    editor.dispatchEvent(direct);
    expect({ seen, defaultPrevented: direct.defaultPrevented }).toEqual({ seen: 1, defaultPrevented: false });
  });

  it('does not arm for a composing Enter', () => {
    const { row, editor } = fixtures();
    release = installOpenChordGuard();
    let seen = 0;
    editor.addEventListener('keydown', () => { seen += 1; });

    row.dispatchEvent(key('keydown', 'Enter', { ctrlKey: true, keyCode: 229 }));
    const direct = key('keydown', 'Enter', { ctrlKey: true });
    editor.dispatchEvent(direct);
    expect({ seen, defaultPrevented: direct.defaultPrevented }).toEqual({ seen: 1, defaultPrevented: false });
  });
});
