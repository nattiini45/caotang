// @vitest-environment jsdom

/** The Settings Hooks form's section-limits checkbox (hooks.md §5, goals-progress §11). */
import { act } from 'react';
import { expect, it, vi } from 'vitest';

import { HookSettings } from '../src/components/HookSettings.js';
import type { ProjectSession } from '../src/app/session.js';
import type { AppServices } from '../src/app/services.js';
import { findButton, setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

vi.mock('../src/components/McpHookSettings.js', () => ({ McpHookSettings: () => null }));
vi.mock('../src/components/ModelHookSettings.js', () => ({ ModelHookSettings: () => null }));

const dispatched: { readonly name: string; readonly params: unknown }[] = [];
const session = {
  projectId: 'p_123456789A',
  state: { manifest: { agent: { hooks: [] } } },
  subscribe: () => () => undefined,
  getVersion: () => 0,
  dispatch: (name: string, params: unknown) => {
    dispatched.push({ name, params });
    return { ok: true, value: {} };
  },
} as unknown as ProjectSession;

setupEnglish();

const view = setupView({ stubs: ['layout'] });

async function field(labelText: string): Promise<HTMLElement> {
  const label = [...view.host.querySelectorAll('label')].find((candidate) => candidate.textContent?.trim() === labelText);
  if (label === undefined) throw new Error(`no field ${labelText}`);
  return label;
}

async function setValue(element: HTMLInputElement | HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

async function openWordsForm(): Promise<HTMLInputElement> {
  dispatched.length = 0;
  await view.render(<HookSettings session={session} services={{} as AppServices} />);
  await act(async () => {
    findButton(view.host, 'Add hook').click();
  });
  await setValue((await field('Name')).querySelector<HTMLInputElement>('input') as HTMLInputElement, 'Section limits');
  await setValue(view.host.querySelector<HTMLSelectElement>('select[aria-label="Check"]') as HTMLSelectElement, 'words');
  const box = (await field('Enforce the project’s section limits')).querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (box === null) throw new Error('no limits checkbox');
  return box;
}

async function submit(): Promise<void> {
  await act(async () => {
    view.host.querySelector('form.settings-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

it('offers the section-limits checkbox and saves a words check with limits: true only when it is ticked', async () => {
  const box = await openWordsForm();
  expect(box.checked).toBe(false);
  await act(async () => {
    box.click();
  });
  expect(box.checked).toBe(true);
  await submit();
  expect(dispatched).toHaveLength(1);
  expect(dispatched[0]).toMatchObject({
    name: 'hook.save',
    params: { hook: { name: 'Section limits', event: 'tool.before', handler: { kind: 'check', check: { kind: 'words', min: 1, limits: true } } } },
  });
});

it('leaves limits out when the checkbox is ticked and then unticked', async () => {
  const box = await openWordsForm();
  await act(async () => {
    box.click();
  });
  await act(async () => {
    box.click();
  });
  expect(box.checked).toBe(false);
  await submit();
  expect(dispatched[0]).toMatchObject({
    name: 'hook.save',
    params: { hook: { handler: { kind: 'check', check: { kind: 'words', min: 1 } } } },
  });
  const check = (dispatched[0]?.params as { hook: { handler: { check: Record<string, unknown> } } }).hook.handler.check;
  expect(check).not.toHaveProperty('limits');
});
