import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';

import { desktopCommandOf, menuTemplate, readDesktop } from '../src/menu.mjs';
import type { NativeDesktop, NativeLabels } from '../src/os-contract.cjs';

/** The native Window menu's in-app part (window-manager.md §10, W-6). */

const labels = new Proxy({}, { get: (_t, key) => (key === 'places' ? undefined : String(key)) }) as unknown as NativeLabels;
const desktop: NativeDesktop = {
  windowMenu: 'Window menu',
  arrangements: [
    { preset: 'side-by-side', label: 'Arrange side by side' },
    { preset: 'grid', label: 'Arrange in a grid' },
  ],
  windows: [
    { id: 'binder:main', title: 'Binder', focused: false },
    { id: 'document:1', title: 'The Landing', focused: true },
  ],
};

function windowMenu(platform: NodeJS.Platform, facts: Partial<{ desktop: NativeDesktop }> = {}): MenuItemConstructorOptions[] {
  const menu = menuTemplate({ platform, labels, appName: 'Caotang', project: true, ...facts }).find((item) => item.label === 'window');
  return menu?.submenu as MenuItemConstructorOptions[];
}

describe('the native Window menu', () => {
  it('lists the window menu, the arrangements and every in-app window, the one in front checked', () => {
    const items = windowMenu('linux', { desktop }).filter((item) => item.type !== 'separator');
    expect(items.map((item) => item.label)).toEqual(['minimize', 'closeWindow', 'Window menu', 'Arrange side by side', 'Arrange in a grid', 'Binder', 'The Landing']);
    expect(items.find((item) => item.label === 'The Landing')).toMatchObject({ type: 'checkbox', checked: true });
    expect(items.find((item) => item.label === 'Window menu')?.accelerator).toBe('Alt+Space');
  });

  it('keeps Alt+Space off macOS, and lists nothing of the desktop while it is not on screen', () => {
    expect(windowMenu('darwin', { desktop }).find((item) => item.label === 'Window menu')?.accelerator).toBeUndefined();
    expect(windowMenu('linux').map((item) => item.label)).toEqual(['minimize', 'closeWindow']);
  });

  it('turns each item back into the command the page answers', () => {
    const items = windowMenu('linux', { desktop });
    expect(items.map((item) => desktopCommandOf(item)).filter((c) => c !== null)).toEqual([
      { kind: 'window-menu' },
      { kind: 'arrange', preset: 'side-by-side' },
      { kind: 'arrange', preset: 'grid' },
      { kind: 'focus-window', id: 'binder:main' },
      { kind: 'focus-window', id: 'document:1' },
    ]);
    expect(desktopCommandOf({ id: 'arrange:everything' })).toBeNull();
  });

  it('trusts only well-formed desktop state from the page', () => {
    expect(readDesktop(null)).toBeUndefined();
    expect(readDesktop({ windows: 'x', arrangements: [], windowMenu: 'W' })).toBeUndefined();
    expect(
      readDesktop({
        windowMenu: 'W',
        arrangements: [{ preset: 'grid', label: 'Grid' }, { preset: 'nope', label: 'No' }],
        windows: [{ id: 'a', title: 'A', focused: 1 }, { id: 3, title: 'B' }, ...Array.from({ length: 80 }, (_, i) => ({ id: `w${i}`, title: 'T', focused: false }))],
      }),
    ).toMatchObject({ arrangements: [{ preset: 'grid', label: 'Grid' }], windows: expect.arrayContaining([{ id: 'a', title: 'A', focused: false }]) });
    expect(readDesktop({ windowMenu: 'W', arrangements: [], windows: Array.from({ length: 80 }, (_, i) => ({ id: `w${i}`, title: 'T' })) })?.windows).toHaveLength(64);
  });
});
