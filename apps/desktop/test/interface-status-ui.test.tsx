// @vitest-environment jsdom

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyInterface, currentInterface, interfaceStatus, setModernShellLoader } from '../src/app/interface.js';
import { DEFAULT_SETTINGS } from '../src/app/settings.js';
import type { AppServices } from '../src/app/services.js';
import { Settings } from '../src/components/Settings.js';
import { setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

const services = { settings: { current: () => DEFAULT_SETTINGS, subscribe: () => () => undefined } } as unknown as AppServices;

setupEnglish();

beforeEach(async () => {
  localStorage.clear();
  setModernShellLoader(() => Promise.resolve());
  await applyInterface('classic');
});

afterEach(() => {
  vi.restoreAllMocks();
  setModernShellLoader(() => Promise.resolve());
});

const view = setupView({ id: 'root', stubs: ['dialog'] });

/** Settings open on its Appearance section; the page element it is drawn in. */
async function renderSettings(): Promise<HTMLDivElement> {
  await view.render(<Settings services={services} session={null} store={null} initialSection="appearance" onClose={() => undefined} />);
  return view.host;
}

describe('Settings interface load feedback', () => {
  it('announces a failed Modern switch beside the choice and retries without losing radio focus', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('Private loader detail')).mockResolvedValue(undefined);
    setModernShellLoader(load);
    const host = await renderSettings();
    const modern = host.querySelectorAll<HTMLInputElement>('input[name="shell"]')[1];
    if (!modern) throw new Error('Missing Modern radio');
    modern.focus();
    await act(async () => modern.click());
    expect(document.activeElement).toBe(modern);
    expect(modern.checked).toBe(true);
    expect(currentInterface()).toBe('classic');
    const choice = host.querySelector('[data-testid="interface-choice"]');
    expect(choice?.getAttribute('data-state')).toBe('failed');
    expect(choice?.nextElementSibling?.textContent).toContain('Modern could not load. The current interface is still in use. Try again or choose Classic.');
    expect(host.querySelector('[role="alert"]')?.textContent).not.toContain('Private loader detail');
    expect(localStorage.getItem('caotang.interface')).toBe('modern');
    const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
    if (!retry) throw new Error('Missing retry button');
    retry.focus();
    await act(async () => retry.click());
    expect(document.activeElement).toBe(modern);
    expect(load).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(choice?.getAttribute('data-state')).toBe('ready');
    expect(currentInterface()).toBe('modern');
  });

  it('subscribes to external choices and shows a pending load without disabling Classic', async () => {
    const host = await renderSettings();
    let finish!: () => void;
    setModernShellLoader(() => new Promise<void>((resolve) => { finish = resolve; }));
    let load!: Promise<unknown>;
    await act(async () => { load = applyInterface('modern'); });
    const radios = host.querySelectorAll<HTMLInputElement>('input[name="shell"]');
    expect(radios[1]?.checked).toBe(true);
    expect(radios[0]?.disabled).toBe(false);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Loading the interface…');
    await act(async () => { radios[0]?.click(); });
    expect(interfaceStatus().chosen).toBe('classic');
    await act(async () => { finish(); await load; });
    expect(radios[0]?.checked).toBe(true);
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('retains failure feedback after Settings is reopened', async () => {
    setModernShellLoader(() => Promise.reject(new Error('Offline')));
    await applyInterface('modern').catch(() => undefined);
    const host = await renderSettings();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Modern could not load.');
    expect(host.querySelectorAll<HTMLInputElement>('input[name="shell"]')[1]?.checked).toBe(true);
  });
});
