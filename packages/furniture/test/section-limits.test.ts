/**
 * Section limits (goals-progress §11): the pages metric and the exclusions a limited goal reads from its probe.
 */
import { describe, expect, it } from 'vitest';

import { goalProgress, sessionGoalProblems, type GoalProbe, type ProjectGoal } from '../src/index.js';

const TODAY = '2026-10-08';

function goal(overrides: Partial<ProjectGoal> = {}): ProjectGoal {
  return {
    id: 'g_ABCDEFGHJK',
    nodeId: 'manuscript',
    metric: 'words',
    comparator: 'at-most',
    target: 1_000,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('a section limit (goals-progress §11)', () => {
  it('reads the pages metric from the probe, and 0 when the probe cannot count pages', () => {
    const probe: GoalProbe = { wordsOf: () => 9_999, isGoalTarget: () => true, pagesOf: () => 3 };
    expect(goalProgress(goal({ metric: 'pages', target: 5 }), probe, TODAY)).toMatchObject({ current: 3, met: true, state: 'met' });
    const noPages: GoalProbe = { wordsOf: () => 9_999, isGoalTarget: () => true };
    expect(goalProgress(goal({ metric: 'pages', target: 5 }), noPages, TODAY)).toMatchObject({ current: 0, met: true });
  });

  it('counts a goal with exclusions through the probe\'s own rule, not the plain sums', () => {
    const probe: GoalProbe = {
      wordsOf: () => 9_999,
      isGoalTarget: () => true,
      limitOf: (_nodeId, metric, exclude) => (metric === 'words' && exclude.includes('footnotes') ? 4 : 9_999),
    };
    const progress = goalProgress(goal({ exclude: ['footnotes'], target: 5 }), probe, TODAY);
    expect(progress).toMatchObject({ current: 4, met: true, state: 'met' });
    const exceeded = goalProgress(goal({ exclude: ['footnotes'], target: 3 }), probe, TODAY);
    expect(exceeded).toMatchObject({ current: 4, met: false, state: 'exceeded' });
  });

  it('refuses exclusions on a weekly or monthly goal', () => {
    const problems = sessionGoalProblems({
      kind: 'weekly',
      nodeId: 'manuscript',
      metric: 'words',
      comparator: 'at-least',
      hasDeadline: false,
      exclude: ['footnotes'],
    });
    expect(problems).toContain('a weekly goal takes no exclusions');
  });
});
