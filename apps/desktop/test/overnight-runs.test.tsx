// @vitest-environment jsdom

import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { UnattendedJob, UnattendedPolicy } from '@caotang/harness';

import type { AgentController } from '../src/app/agent.js';
import { OvernightRuns } from '../src/components/OvernightRuns.js';
import { setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();
afterEach(() => {
  vi.restoreAllMocks();
});

const view = setupView({ stubs: ['dialog', 'layout', 'resizeObserver'] });

function fakeAgent(startUnattended = vi.fn(async (_jobs: readonly UnattendedJob[], _policy: UnattendedPolicy) => ({
  ok: true as const,
  handle: { report: new Promise<never>(() => undefined), stop: () => undefined },
}))) {
  return { agent: { unattendedState: () => null, startUnattended } as unknown as AgentController, startUnattended };
}

function field<T extends HTMLElement>(testId: string): T {
  const found = document.body.querySelector<T>(`[data-testid="${testId}"]`);
  if (found === null) throw new Error(`missing ${testId}: ${document.body.textContent ?? ''}`);
  return found;
}

async function openDialog(): Promise<void> {
  await act(async () => field<HTMLButtonElement>('overnight-open').click());
}

async function fillJobs(text: string): Promise<void> {
  const textarea = field<HTMLTextAreaElement>('overnight-jobs');
  await act(async () => {
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function start(limits: { readonly deadline?: string; readonly tokens?: string } = {}): Promise<void> {
  if (limits.deadline !== undefined) {
    const deadline = field<HTMLInputElement>('overnight-deadline');
    await act(async () => {
      deadline.value = limits.deadline!;
      deadline.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  if (limits.tokens !== undefined) {
    const tokens = field<HTMLInputElement>('overnight-tokens');
    await act(async () => {
      tokens.value = limits.tokens!;
      tokens.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  await act(async () => field<HTMLButtonElement>('overnight-start').click());
}

it('queues a goal line as a continuity goal under the run limits, beside the instruction lines', async () => {
  const { agent, startUnattended } = fakeAgent();
  await view.render(<OvernightRuns agent={agent} coherenceChecks={['codex.never-mentioned', 'timeline.order-drift'] as const} />);
  await openDialog();
  await fillJobs('Draft the missing scene.\ngoal: keep the timeline straight.');
  await start({ deadline: '2030-01-02T01:30', tokens: '50000' });

  expect(startUnattended).toHaveBeenCalledTimes(1);
  const [jobs, policy] = startUnattended.mock.calls[0]!;
  expect(jobs).toEqual([
    { kind: 'intent', id: 'job-1', intent: 'Draft the missing scene.' },
    {
      kind: 'goal',
      id: 'job-2',
      goal: {
        id: 'job-2',
        intent: 'keep the timeline straight.',
        checks: [{ kind: 'coherence.clean', scope: { mode: 'full' }, checks: ['codex.never-mentioned', 'timeline.order-drift'] }],
        limits: policy.limits,
      },
    },
  ]);
  expect(policy).toMatchObject({ limits: { maxTokens: 50_000 }, applyWriteAuto: false, onJobFailure: 'continue', pauseAfterProviderFailures: 3, role: 'background' });
  expect(new Date(policy.limits.deadline).getTime()).toBe(new Date('2030-01-02T01:30').getTime());
});

it('refuses a goal line when no coherence check is enabled, and starts nothing', async () => {
  const { agent, startUnattended } = fakeAgent();
  await view.render(<OvernightRuns agent={agent} coherenceChecks={[]} />);
  await openDialog();
  await fillJobs('goal: keep it straight');
  await start({ tokens: '50000' });
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('A goal job needs at least one coherence check enabled in Settings.');
  expect(startUnattended).not.toHaveBeenCalled();
});

it('refuses a goal line with no words after the prefix, and an empty list, before starting', async () => {
  const { agent, startUnattended } = fakeAgent();
  await view.render(<OvernightRuns agent={agent} coherenceChecks={['codex.never-mentioned'] as const} />);
  await openDialog();
  await fillJobs('goal:   ');
  await start({ tokens: '50000' });
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('Write what the goal should do after goal:.');
  await fillJobs('   ');
  await start();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('Write at least one job, one per line.');
  expect(startUnattended).not.toHaveBeenCalled();
});


it('shows the work a failed job left beside its failure reason, and nothing extra when it left none', async () => {
  const report = {
    runId: 'unattended-1',
    startedAt: 1,
    endedAt: 2,
    jobs: [
      { id: 'job-1', intent: 'Fill the synopsis.', status: 'failed' as const, staged: 2, applied: 0, reason: 'the model call failed' },
      { id: 'job-2', intent: 'Plain failure.', status: 'failed' as const, staged: 0, applied: 0, reason: 'the plan was empty' },
    ],
    spend: { modelCalls: 1, promptTokens: 10, completionTokens: 5, estimatedTokens: 0, steps: 0, activeMs: 0 },
  };
  const agent = { unattendedState: () => ({ running: false, done: 2, total: 2, report }), startUnattended: vi.fn() } as unknown as AgentController;
  await view.render(<OvernightRuns agent={agent} />);
  const rows = [...document.body.querySelectorAll('[data-testid="overnight-report"] li')].map((row) => row.textContent);
  expect(rows).toEqual([
    'Fill the synopsis. — failed: the model call failed — 2 staged for review',
    'Plain failure. — failed: the plan was empty',
  ]);
});
