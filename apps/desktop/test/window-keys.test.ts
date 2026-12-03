import { describe, expect, it } from 'vitest';

import type { KeyFacts } from '../src/app/keymap.js';
import { resolveWindowKey } from '../src/app/window-keys.js';

const facts = (key: string, code: string, mods: Partial<KeyFacts> = {}): KeyFacts => ({
  key,
  code,
  ctrl: true,
  alt: true,
  shift: false,
  meta: false,
  altGraph: false,
  ...mods,
});

describe('resolveWindowKey: the W-3 tab and preset chords (window-manager.md §6.1)', () => {
  it('reads Ctrl+Alt+PageDown and PageUp as next and previous tab', () => {
    expect(resolveWindowKey(facts('PageDown', 'PageDown'))).toBe('tab-next');
    expect(resolveWindowKey(facts('PageUp', 'PageUp'))).toBe('tab-previous');
  });
  it('reads Ctrl+Alt+N as moving the active tab to a new window, also on a layout without Latin letters', () => {
    expect(resolveWindowKey(facts('n', 'KeyN'))).toBe('tab-detach');
    expect(resolveWindowKey(facts('т', 'KeyN'))).toBe('tab-detach');
  });
  it('reads Ctrl+Alt+1 to 4 as the presets', () => {
    expect(resolveWindowKey(facts('1', 'Digit1'))).toBe('preset-side-by-side');
    expect(resolveWindowKey(facts('2', 'Digit2'))).toBe('preset-three-columns');
    expect(resolveWindowKey(facts('3', 'Digit3'))).toBe('preset-grid');
    expect(resolveWindowKey(facts('4', 'Digit4'))).toBe('preset-write-agent');
  });
  it('leaves Ctrl+PageDown, AltGr and Shift chords to the browser', () => {
    expect(resolveWindowKey(facts('PageDown', 'PageDown', { alt: false }))).toBeNull();
    expect(resolveWindowKey(facts('n', 'KeyN', { altGraph: true }))).toBeNull();
    expect(resolveWindowKey(facts('N', 'KeyN', { shift: true }))).toBeNull();
  });
});
