/**
 * A reviewed macro in a whole turn (extensibility.md §10), on the mock provider: the planner finds `macro.<slug>` by a search, calls it
 * with the chapter it means, and the run is the expansion's — one undo group, as the plan's own. A macro the writer has not reviewed is
 * neither found nor callable in the turn.
 */

import type { ProjectMacro } from '@caotang/bus';
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@caotang/store';

import { macroPin } from '../../src/index.js';
import { evaluate, type Scenario } from '../../src/agent/eval.js';
import { FRIEND, makeState } from '../fixtures.js';
import { mockGateway } from '../agent/gateway.js';
import { steps, transcript } from '../agent/scripts.js';

const MACRO: ProjectMacro = {
  id: 'm_7K2QX9M4A1',
  slug: 'revise-chapter',
  name: 'Revise chapter',
  description: 'Marks a scene revised and notes the revision.',
  params: {
    kind: 'object',
    description: 'The macro params.',
    properties: {
      chapter: { kind: 'string', description: 'The chapter or scene.' },
      status: { kind: 'enum', description: 'The status.', values: ['draft', 'revised', 'final'], default: 'revised' },
    },
    required: ['chapter'],
  },
  steps: [
    { tool: 'meta.set', params: { targets: [{ $param: 'chapter' }], status: { $param: 'status' } }, expect: 'The chapter is marked.' },
    { tool: 'notes.append', params: { doc: { $param: 'chapter' }, text: 'Revised.' }, expect: 'A note is added.' },
  ],
};

function projectWithMacro(): ProjectState {
  const state = makeState();
  state.manifest.macros = [structuredClone(MACRO)];
  return state;
}

const statusOf = (state: ProjectState): string | null => state.manifest.tree.find((node) => node.id === FRIEND)?.status ?? null;
const notesOf = (state: ProjectState): string => state.manifest.tree.find((node) => node.id === FRIEND)?.notes ?? '';
const INTENT = 'Run my revise-chapter macro on The Friend.';

function macroScenario(reviewed: boolean): Scenario {
  return {
    name: reviewed ? 'run my revise-chapter macro' : 'the macro is not reviewed',
    category: 'multi-step',
    intent: INTENT,
    project: projectWithMacro,
    macros: { reviewedPin: () => (reviewed ? macroPin(MACRO) : undefined) },
    gateway: () =>
      mockGateway([
        transcript(INTENT, [
          steps({ tool: 'tool.search', params: { query: 'revise chapter macro' }, expect: 'the macro is loaded' }),
          steps({ tool: 'macro.revise-chapter', params: { chapter: 'The Friend' }, expect: 'The Friend is marked revised and noted' }),
        ]),
      ]),
    expect: reviewed
      ? {
          status: 'applied',
          trace: {
            matcher: 'strict',
            calls: [
              { tool: 'tool.search', outcome: 'ok' },
              { tool: 'macro.revise-chapter', outcome: 'ok' },
            ],
          },
          reached: { 'macro.revise-chapter': 'search' },
          state: (state) => {
            const problems: string[] = [];
            if (statusOf(state) !== 'revised') problems.push(`The Friend is ${JSON.stringify(statusOf(state))}`);
            if (!notesOf(state).includes('Revised.')) problems.push('no revision note');
            return problems;
          },
        }
      : {
          // The search finds nothing, and the scripted call is refused as no such tool: the turn cannot run the macro.
          status: 'failed',
          state: (state) => (statusOf(state) === null && notesOf(state) === '' ? [] : [`The Friend is ${JSON.stringify(statusOf(state))}`]),
        },
  };
}

describe('a macro the writer reviewed, in a turn', () => {
  it('is found by the search, called by the planner, and runs as its expansion', async () => {
    const result = await evaluate(macroScenario(true));
    expect(result.failures).toEqual([]);
  });
});

describe('a macro the writer has not reviewed, in a turn', () => {
  it('is neither found nor callable, and the project is unchanged', async () => {
    const result = await evaluate(macroScenario(false));
    expect(result.failures).toEqual([]);
  });
});
