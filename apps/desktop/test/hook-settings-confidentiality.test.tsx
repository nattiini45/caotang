// @vitest-environment jsdom

import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { createEmptyManifest, createProjectState } from '@caotang/store';
import { DEFAULT_SETTINGS } from '../src/app/settings.js';
import { SettingsStore } from '../src/app/services.js';
import type { AppServices } from '../src/app/services.js';
import type { ProjectSession } from '../src/app/session.js';
import { HookSettings } from '../src/components/HookSettings.js';
import { activateEnglish } from '../src/i18n/runtime.js';
import { mount } from './support/dom.js';
import { memoryDb } from './support/session.js';

const initialHook = {
  id: 'h_0000000000',
  name: 'Confidentiality',
  event: 'provider.before' as const,
  handler: { kind: 'check' as const, check: { kind: 'confidentiality' as const, pseudonyms: [{ from: 'Elena', to: 'Party A' }] } },
  onBlock: 'block' as const,
  enabled: true,
};

function fixture(hook: typeof initialHook = initialHook) {
  const manifest = createEmptyManifest('Hooks');
  manifest.agent = { hooks: [hook] };
  const state = createProjectState(manifest);
  const dispatched: { name: string; params: unknown }[] = [];
  const session = {
    subscribe: () => () => undefined,
    getVersion: () => 0,
    state,
    dispatch: (name: string, params: unknown) => {
      dispatched.push({ name, params });
      return { ok: true, value: {} };
    },
  } as unknown as ProjectSession;
  const db = memoryDb();
  const settings = new SettingsStore(db, DEFAULT_SETTINGS);
  const client = { onHealthChange: () => () => undefined, onToolListChanged: () => () => undefined };
  const services = { db, settings, mcp: { client } } as unknown as AppServices;
  return { session, services, dispatched };
}

async function setTextarea(host: HTMLElement, value: string): Promise<void> {
  const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Party pseudonyms"]');
  expect(textarea).toBeTruthy();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(textarea, value);
    textarea?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('the confidentiality party map in Settings › Hooks', () => {
  it('rejects a malformed line with its line number and saves nothing until the whole draft is valid', async () => {
    activateEnglish();
    const { session, services, dispatched } = fixture();
    const view = mount({ stubs: ['resizeObserver', 'layout'] });
    try {
      await view.render(<HookSettings session={session} services={services} />);
      const edit = [...view.host.querySelectorAll('button')].find((button) => button.textContent?.startsWith('Edit'));
      expect(edit).toBeTruthy();
      await act(async () => { edit?.click(); });

      await setTextarea(view.host, 'Elena = Party A\nRobert =');
      const alert = view.host.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain('Line 2');

      await act(async () => {
        view.host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(dispatched).toHaveLength(0);
      expect(view.host.querySelector('[role="alert"]')?.textContent).toContain('Line 2');

      await setTextarea(view.host, 'Elena = Party A\nRobert = Party B');
      await act(async () => {
        view.host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(dispatched).toHaveLength(1);
      const saved = dispatched[0]?.params as { hook: { handler: { check: { pseudonyms: unknown[] } } } };
      expect(saved.hook.handler.check.pseudonyms).toEqual([{ from: 'Elena', to: 'Party A' }, { from: 'Robert', to: 'Party B' }]);
    } finally {
      await view.unmount();
    }
  });

  it('saves the party map still shown after switching check kinds away and back', async () => {
    activateEnglish();
    const { session, services, dispatched } = fixture();
    const view = mount({ stubs: ['resizeObserver', 'layout'] });
    try {
      await view.render(<HookSettings session={session} services={services} />);
      const edit = [...view.host.querySelectorAll('button')].find((button) => button.textContent?.startsWith('Edit'));
      await act(async () => { edit?.click(); });
      const setCheck = async (value: string): Promise<void> => {
        const select = view.host.querySelector<HTMLSelectElement>('select[aria-label="Check"]');
        expect(select).toBeTruthy();
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        await act(async () => {
          setter?.call(select, value);
          select?.dispatchEvent(new Event('change', { bubbles: true }));
        });
      };
      await setCheck('pattern');
      await setCheck('confidentiality');
      const textarea = view.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Party pseudonyms"]');
      expect(textarea?.value).toBe('Elena = Party A');
      await act(async () => {
        view.host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(dispatched).toHaveLength(1);
      const saved = dispatched[0]?.params as { hook: { handler: { check: { localOnly?: boolean; pseudonyms?: unknown[] } } } };
      expect(saved.hook.handler.check.pseudonyms).toEqual([{ from: 'Elena', to: 'Party A' }]);
      expect(saved.hook.handler.check.localOnly).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('round-trips a protected name containing = or \\ through an unrelated rename', async () => {
    activateEnglish();
    const special = {
      ...initialHook,
      handler: {
        ...initialHook.handler,
        check: { ...initialHook.handler.check, pseudonyms: [{ from: 'A = B', to: 'Party X' }, { from: 'C\\D', to: 'Party Y' }] },
      },
    };
    const { session, services, dispatched } = fixture(special);
    const view = mount({ stubs: ['resizeObserver', 'layout'] });
    try {
      await view.render(<HookSettings session={session} services={services} />);
      const edit = [...view.host.querySelectorAll('button')].find((button) => button.textContent?.startsWith('Edit'));
      await act(async () => { edit?.click(); });
      const textarea = view.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Party pseudonyms"]');
      expect(textarea?.value).toBe('A \\= B = Party X\nC\\\\D = Party Y');
      const nameInput = view.host.querySelector<HTMLInputElement>('form input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      await act(async () => {
        setter?.call(nameInput, 'Renamed hook');
        nameInput?.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        view.host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(dispatched).toHaveLength(1);
      const saved = dispatched[0]?.params as { hook: { name: string; handler: { check: { pseudonyms: unknown[] } } } };
      expect(saved.hook.name).toBe('Renamed hook');
      expect(saved.hook.handler.check.pseudonyms).toEqual([{ from: 'A = B', to: 'Party X' }, { from: 'C\\D', to: 'Party Y' }]);
    } finally {
      await view.unmount();
    }
  });

  it('preserves edge whitespace and embedded newlines in stored party names through an unrelated edit', async () => {
    activateEnglish();
    const special = {
      ...initialHook,
      handler: {
        ...initialHook.handler,
        check: {
          ...initialHook.handler.check,
          pseudonyms: [{ from: ' Acme ', to: ' Party X ' }, { from: 'Line\nBreak', to: 'Tab\tName ' }],
        },
      },
    };
    const { session, services, dispatched } = fixture(special);
    const view = mount({ stubs: ['resizeObserver', 'layout'] });
    try {
      await view.render(<HookSettings session={session} services={services} />);
      const edit = [...view.host.querySelectorAll('button')].find((button) => button.textContent?.startsWith('Edit'));
      await act(async () => { edit?.click(); });
      const textarea = view.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Party pseudonyms"]');
      expect(textarea?.value.split('\n')).toHaveLength(2);
      const nameInput = view.host.querySelector<HTMLInputElement>('form input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      await act(async () => {
        setter?.call(nameInput, 'Renamed hook');
        nameInput?.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        view.host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(dispatched).toHaveLength(1);
      const saved = dispatched[0]?.params as { hook: { handler: { check: { pseudonyms: unknown[] } } } };
      expect(saved.hook.handler.check.pseudonyms).toEqual([
        { from: ' Acme ', to: ' Party X ' },
        { from: 'Line\nBreak', to: 'Tab\tName ' },
      ]);
    } finally {
      await view.unmount();
    }
  });

  it('reports a line without a separator by its line number', async () => {
    activateEnglish();
    const { session, services, dispatched } = fixture();
    const view = mount({ stubs: ['resizeObserver', 'layout'] });
    try {
      await view.render(<HookSettings session={session} services={services} />);
      const edit = [...view.host.querySelectorAll('button')].find((button) => button.textContent?.startsWith('Edit'));
      await act(async () => { edit?.click(); });
      await setTextarea(view.host, 'Elena = Party A\nRobert Party B');
      expect(view.host.querySelector('[role="alert"]')?.textContent).toContain('Line 2');
      await act(async () => {
        view.host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(dispatched).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });
});
