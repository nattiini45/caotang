import { describe, expect, it } from 'vitest';

import type { UnattendedPolicy } from '@caotang/harness';

import { overnightJobs } from '../src/app/overnight-jobs.js';

const LIMITS: UnattendedPolicy['limits'] = { deadline: 1_800_000, maxTokens: 100_000 };
const CHECKS = ['codex.never-mentioned', 'timeline.order-drift'] as const;

describe('the Overnight runs job lines (agent-harness §14)', () => {
  it('makes one intent job per non-blank line, numbered in order', () => {
    expect(overnightJobs('  Draft the opening.  \n\nTag The Storm.\n', LIMITS, CHECKS)).toEqual({
      ok: true,
      jobs: [
        { kind: 'intent', id: 'job-1', intent: 'Draft the opening.' },
        { kind: 'intent', id: 'job-2', intent: 'Tag The Storm.' },
      ],
    });
  });

  it('makes a line starting with goal: a continuity goal over the whole manuscript under the run limits', () => {
    const result = overnightJobs('Check for continuity problems.\nGoal: keep the timeline straight.', LIMITS, CHECKS);
    expect(result).toEqual({
      ok: true,
      jobs: [
        { kind: 'intent', id: 'job-1', intent: 'Check for continuity problems.' },
        {
          kind: 'goal',
          id: 'job-2',
          goal: {
            id: 'job-2',
            intent: 'keep the timeline straight.',
            checks: [{ kind: 'coherence.clean', scope: { mode: 'full' }, checks: [...CHECKS] }],
            limits: { deadline: 1_800_000, maxTokens: 100_000 },
          },
        },
      ],
    });
  });

  it('leaves a line that only mentions goal: as an instruction', () => {
    expect(overnightJobs('Ask the agent what my goal: is', LIMITS, [])).toEqual({
      ok: true,
      jobs: [{ kind: 'intent', id: 'job-1', intent: 'Ask the agent what my goal: is' }],
    });
  });

  it.each([
    ['only blank lines', ' \n\t\n', CHECKS, 'empty', 1],
    ['a goal line with no words after the prefix', 'Tag The Storm.\n  goal:   ', CHECKS, 'goal-intent', 2],
    ['a goal line when no coherence check is enabled', 'goal: keep it straight', [], 'checks-off', 1],
  ] as const)('refuses %s, naming the line the writer sees', (_name, text, checks, problem, line) => {
    expect(overnightJobs(text, LIMITS, checks)).toEqual({ ok: false, problem, line });
  });
});
