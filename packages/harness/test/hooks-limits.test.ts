/**
 * The hooks `words` check with `limits: true` enforces the project's section limits (hooks.md §5, goals-progress §11):
 * every `at-most` project goal on a folder that contains a touched document is counted with its exclusions applied.
 */
import { setBody } from '@caotang/store';
import { describe, expect, it } from 'vitest';

import { createHookRunner, type HookInput, type HookSpec } from '../src/index.js';
import { CHAPTER_ONE, LANDING, STORM, makeState } from './fixtures.js';

const STAMP = '2026-10-08T09:00:00.000Z';

function limit(over: Record<string, unknown> = {}): NonNullable<ReturnType<typeof makeState>['manifest']['goals']>[number] {
  return {
    id: 'g_ABCDEFGHJK',
    nodeId: CHAPTER_ONE,
    metric: 'words',
    comparator: 'at-most',
    target: 5,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  } as NonNullable<ReturnType<typeof makeState>['manifest']['goals']>[number];
}

function hook(over: Partial<HookSpec> = {}): HookSpec {
  return {
    id: 'h_7K2QX9M4A1',
    name: 'Section limits',
    event: 'tool.after',
    handler: { kind: 'check', check: { kind: 'words', limits: true } },
    enabled: true,
    ...over,
  };
}

const input = (over: Partial<HookInput> = {}): HookInput => ({ event: 'tool.after', tool: 'scene.apply', params: {}, affected: [LANDING], ...over });

describe('the words check with section limits (hooks.md §5)', () => {
  it('names the section, its count and its limit when a document a call changed is over the limit', () => {
    const state = makeState();
    state.manifest.goals = [limit()];
    const [run] = createHookRunner([hook()], { state }).run(input());
    expect(run?.decision).toEqual({ action: 'context', text: '“Chapter 1” is 11 words, over the 5-word limit.' });
  });

  it('leaves out what the goal excludes, and says nothing when the section is within its limit', () => {
    const state = makeState();
    setBody(state, STORM, '');
    setBody(state, LANDING, 'one two three[^1]\n\n[^1]: four five six');
    state.manifest.goals = [limit({ target: 3, exclude: ['footnotes'] })];
    expect(createHookRunner([hook()], { state }).run(input())[0]?.decision.action).toBe('allow');
    state.manifest.goals = [limit({ target: 3 })];
    const [run] = createHookRunner([hook()], { state }).run(input());
    expect(run?.decision).toMatchObject({ action: 'context', text: '“Chapter 1” is 7 words, over the 3-word limit.' });
  });

  it('counts the prose a call would write before it runs, and blocks under onBlock', () => {
    const state = makeState();
    setBody(state, STORM, '');
    setBody(state, LANDING, 'one two');
    state.manifest.goals = [limit({ target: 3 })];
    const before = createHookRunner([hook({ event: 'tool.before', onBlock: 'block' })], { state }).run(
      input({ event: 'tool.before', text: 'one two three four' }),
    );
    expect(before[0]?.decision).toEqual({ action: 'block', reason: '“Chapter 1” is 4 words, over the 3-word limit.' });
  });

  it('counts the pages metric, and says nothing for a project with no limit goal', () => {
    const state = makeState();
    setBody(state, STORM, '');
    setBody(state, LANDING, Array.from({ length: 251 }, () => 'w').join(' '));
    state.manifest.goals = [limit({ metric: 'pages', target: 1 })];
    const [run] = createHookRunner([hook()], { state }).run(input());
    expect(run?.decision).toEqual({ action: 'context', text: '“Chapter 1” is 2 pages, over the 1-page limit.' });
    state.manifest.goals = [];
    expect(createHookRunner([hook()], { state }).run(input())[0]?.decision.action).toBe('allow');
  });

  it('counts a call that names several documents, appends, or stages a passage as the project stands', () => {
    const state = makeState();
    state.manifest.goals = [limit({ target: 15 })];
    const prose = Array.from({ length: 20 }, () => 'w').join(' ');
    const before = hook({ event: 'tool.before', onBlock: 'block' });
    // synopsis.apply names two documents and carries one joined reply: never substituted into each body.
    const synopsis = createHookRunner([before], { state }).run(
      input({ event: 'tool.before', tool: 'synopsis.apply', affected: [LANDING, STORM], text: prose }),
    );
    expect(synopsis[0]?.decision.action).toBe('allow');
    // notes.append adds a fragment to the notes; the stored body is what counts.
    const notes = createHookRunner([before], { state }).run(
      input({ event: 'tool.before', tool: 'notes.append', affected: [LANDING], text: prose }),
    );
    expect(notes[0]?.decision.action).toBe('allow');
    // scene.draft stages a passage rather than replacing the body: the whole-body write scene.apply enforces it.
    const draft = createHookRunner([before], { state }).run(
      input({ event: 'tool.before', tool: 'scene.draft', affected: [LANDING], text: prose }),
    );
    expect(draft[0]?.decision.action).toBe('allow');
  });

  it('leaves a section that has no at-most goal or does not contain the touched document alone', () => {
    const state = makeState();
    state.manifest.goals = [limit({ nodeId: 'n_OTHERCELL', target: 1 })];
    expect(createHookRunner([hook()], { state }).run(input())[0]?.decision.action).toBe('allow');
    state.manifest.goals = [limit({ comparator: 'at-least', target: 1 })];
    expect(createHookRunner([hook()], { state }).run(input())[0]?.decision.action).toBe('allow');
  });
});
