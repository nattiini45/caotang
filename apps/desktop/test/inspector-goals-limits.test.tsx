// @vitest-environment jsdom

/** The Inspector's section-limit controls (goals-progress §11): the pages measure, the exclusions and the save they make. */
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { ProjectGoal } from '@caotang/furniture';
import type { TreeNode } from '@caotang/store';

import type { GoalInput } from '../src/app/furniture-store/model.js';
import type { ProjectSession } from '../src/app/session.js';
import { InspectorGoals } from '../src/components/InspectorGoals.js';
import { setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

const mocks = vi.hoisted(() => ({ saved: [] as GoalInput[], goals: [] as ProjectGoal[] }));

vi.mock('../src/app/furniture-store.js', () => {
  const snapshot = { filters: [], goals: mocks.goals, sessions: [], notices: [] };
  const store = {
    subscribe: () => () => undefined,
    snapshot: () => snapshot,
    saveGoal: (input: GoalInput) => {
      mocks.saved.push(input);
      return { ok: true, value: { id: input.id ?? 'g_ABCDEFGHJK', createdAt: '', updatedAt: '', ...input } };
    },
    deleteGoal: () => undefined,
  };
  const probe = { wordsOf: () => 120, isGoalTarget: () => true, pagesOf: () => 2, limitOf: (_id: string, metric: string) => (metric === 'pages' ? 2 : 120) };
  return { furnitureFor: () => store, goalProbeOf: () => probe };
});

setupEnglish();

const view = setupView({ stubs: ['layout'] });
const NODE = { id: 'n_CHAPTR0001', parentId: 'manuscript', type: 'folder', title: 'Chapter 1', order: 10, status: null, label: null, keywords: [], synopsis: '', notes: '' } as TreeNode;
const session = { state: {}, subscribe: () => () => undefined, getVersion: () => 0 } as unknown as ProjectSession;

function byLabel<T extends Element>(selector: string, label: string): T {
  const found = [...view.host.querySelectorAll<T>(selector)].find((element) => element.getAttribute('aria-label') === label);
  if (found === undefined) throw new Error(`no ${selector} labelled ${label}`);
  return found;
}

async function setSelect(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function setInput(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    (element as HTMLElement).click();
  });
}

function checkbox(name: string): HTMLInputElement {
  const label = [...view.host.querySelectorAll('label')].find((candidate) => candidate.textContent?.trim() === name);
  const input = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (input === null || input === undefined) throw new Error(`no checkbox ${name}`);
  return input;
}

it('offers the Pages (estimated) measure and the exclusions, and saves a section limit', async () => {
  mocks.goals.length = 0;
  mocks.saved.length = 0;
  await view.render(<InspectorGoals session={session} node={NODE} />);
  expect((view.host.textContent ?? '').replace(/[\u2066-\u2069]/g, '')).toContain('No goals on Chapter 1 yet.');
  const measure = byLabel<HTMLSelectElement>('select', 'Inspector goal measure');
  expect([...measure.options].map((option) => option.value)).toEqual(['words', 'chars', 'pages']);
  expect([...measure.options].map((option) => option.textContent)).toContain('Pages (estimated)');
  expect(view.host.querySelector('fieldset.goal-exclusions legend')?.textContent).toBe('Leave out of the count');
  for (const name of ['Footnotes', 'References', 'Appendix', 'Captions']) expect(checkbox(name).checked).toBe(false);

  await setSelect(byLabel<HTMLSelectElement>('select', 'Inspector goal comparison'), 'at-most');
  await setSelect(measure, 'pages');
  await setInput(byLabel<HTMLInputElement>('input', 'Inspector goal pages'), '12');
  await click(checkbox('Footnotes'));
  await click(checkbox('References'));
  expect(checkbox('Footnotes').checked).toBe(true);
  await act(async () => {
    view.host.querySelector('form.goal-add')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(mocks.saved).toEqual([
    {
      nodeId: 'n_CHAPTR0001',
      metric: 'pages',
      kind: 'project',
      resetDay: null,
      exclude: ['footnotes', 'references'],
      comparator: 'at-most',
      target: 12,
      deadline: null,
    },
  ]);
});

it('shows a limited goal\'s progress in pages and loads its exclusions back into the form', async () => {
  mocks.goals.length = 0;
  mocks.goals.push({
    id: 'g_ABCDEFGHJK',
    nodeId: 'n_CHAPTR0001',
    metric: 'pages',
    comparator: 'at-most',
    target: 12,
    exclude: ['footnotes', 'appendix'],
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  });
  await view.render(<InspectorGoals session={session} node={NODE} />);
  const row = view.host.querySelector('li[data-goal="g_ABCDEFGHJK"]');
  expect(row?.querySelector('.goal-line')?.textContent).toContain('2 of 12 pages');
  expect(row?.querySelector('.goal-sentence')?.textContent).toContain('at most 12 pages on');
  const edit = [...(row?.querySelectorAll('button') ?? [])].find((button) => button.textContent === 'Edit');
  if (edit === undefined) throw new Error('no Edit button');
  await click(edit);
  expect(byLabel<HTMLSelectElement>('select', 'Inspector goal measure').value).toBe('pages');
  expect(checkbox('Footnotes').checked).toBe(true);
  expect(checkbox('Appendix').checked).toBe(true);
  expect(checkbox('References').checked).toBe(false);
  expect(checkbox('Captions').checked).toBe(false);
});
