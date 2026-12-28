/**
 * The hooks `words` check with `limits: true` enforces the project's section limits (hooks.md §5, goals-progress §11):
 * every `at-most` project goal on a folder that contains a touched document is counted with its exclusions applied, and
 * a body-writing call counts the body its document will hold after it.
 */
import { addDocument, addFolder, getBody, getRevision, setBody } from '@caotang/store';
import { describe, expect, it } from 'vitest';

import {
  createAgentPorts,
  createAgentSession,
  createHarness,
  createHookRunner,
  type HookInput,
  type HookSpec,
  type PendingCard,
} from '../src/index.js';
import { CHAPTER_ONE, LANDING, OPENED, STORM, makeState } from './fixtures.js';
import { mockGateway } from './agent/gateway.js';
import { answer, prose, steps, transcript } from './agent/scripts.js';

const STAMP = '2026-10-08T09:00:00.000Z';
const CONTAINER = 'n_TAVERN0001';
const DIALOGUE_FOLDER = 'n_DIALOGU001';
const words = (count: number): string => Array.from({ length: count }, () => 'w').join(' ');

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

  it('counts the whole new body a draft writes into an empty document before it runs, and blocks under onBlock', () => {
    const state = makeState();
    setBody(state, STORM, '');
    setBody(state, LANDING, '');
    state.manifest.goals = [limit({ target: 3 })];
    const before = createHookRunner([hook({ event: 'tool.before', onBlock: 'block' })], { state }).run(
      input({ event: 'tool.before', params: { doc: LANDING, mode: 'draft' }, text: 'one two three four' }),
    );
    expect(before[0]?.decision).toEqual({ action: 'block', reason: '“Chapter 1” is 4 words, over the 3-word limit.' });
  });

  it('counts the body a continuation or an anchored rewrite leaves, not only the fragment', () => {
    const state = makeState();
    setBody(state, STORM, '');
    const body = words(120);
    setBody(state, LANDING, body);
    state.manifest.goals = [limit({ target: 100 })];
    const before = hook({ event: 'tool.before', onBlock: 'block' });
    const continued = createHookRunner([before], { state }).run(
      input({ event: 'tool.before', tool: 'scene.apply', params: { doc: LANDING, mode: 'continue' }, text: words(10) }),
    );
    expect(continued[0]?.decision).toEqual({ action: 'block', reason: '“Chapter 1” is 130 words, over the 100-word limit.' });
    // rewrite_selection replaces the anchored range: 120 − 20 + 10 = 110 words.
    const from = 0;
    const to = 39;
    const selection = {
      from,
      to,
      exact: body.slice(from, to),
      prefix: '',
      suffix: body.slice(to, to + 32),
      capturedRevision: getRevision(state, LANDING),
    };
    const rewritten = createHookRunner([before], { state }).run(
      input({ event: 'tool.before', tool: 'scene.apply', params: { doc: LANDING, mode: 'rewrite_selection', selection }, text: words(10) }),
    );
    expect(rewritten[0]?.decision).toEqual({ action: 'block', reason: '“Chapter 1” is 110 words, over the 100-word limit.' });
  });

  it('counts the dialogue a short Ink addition leaves in its container, not only the added Ink', () => {
    const state = makeState();
    addFolder(state, { parentId: 'manuscript', title: 'Dialogue', now: OPENED, id: DIALOGUE_FOLDER });
    addDocument(state, {
      id: CONTAINER,
      parentId: DIALOGUE_FOLDER,
      title: 'Tavern',
      type: 'dialogue',
      body: ['=== start ===', 'Hello there.', '-> END'].join('\n'),
      now: OPENED,
    });
    state.manifest.goals = [limit({ nodeId: DIALOGUE_FOLDER, target: 10 })];
    const before = hook({ event: 'tool.before', onBlock: 'block' });
    const ink = ['=== more ===', 'Extra line.', '-> END'].join('\n');
    const outcome = createHookRunner([before], { state }).run(
      input({ event: 'tool.before', tool: 'dialogue.apply', params: { doc: CONTAINER }, affected: [CONTAINER], text: ink }),
    );
    expect(outcome[0]?.decision.action).toBe('block');
    const reason = outcome[0]?.decision.action === 'block' ? outcome[0].decision.reason : '';
    expect(reason).toMatch(/^“Dialogue” is \d+ words, over the 10-word limit\.$/);
    expect(Number(/is (\d+) words/.exec(reason)?.[1])).toBeGreaterThan(10);
  });

  it('checks a whole-scene draft that fills an empty document before it is written, and not at preflight', () => {
    const state = makeState();
    setBody(state, STORM, '');
    setBody(state, LANDING, '');
    state.manifest.goals = [limit({ target: 500 })];
    const before = hook({ event: 'tool.before', matcher: { tools: ['scene.draft'] }, onBlock: 'block' });
    // No staged proposal yet (the plan card's preflight): the section is counted as it stands and allowed.
    expect(
      createHookRunner([before], { state }).run({
        event: 'tool.before',
        tool: 'scene.draft',
        params: { doc: LANDING, instruction: 'Write.', mode: 'draft' },
        affected: [LANDING],
      })[0]?.decision.action,
    ).toBe('allow');
    // The staged draft fills the empty document: its whole body counts.
    const drafted = createHookRunner([before], { state }).run({
      event: 'tool.before',
      tool: 'scene.draft',
      params: { doc: LANDING, instruction: 'Write.', mode: 'draft' },
      affected: [LANDING],
      proposal: { text: words(600), revision: getRevision(state, LANDING) },
    });
    expect(drafted[0]?.decision).toEqual({ action: 'block', reason: '“Chapter 1” is 600 words, over the 500-word limit.' });
  });

  it('blocks an over-limit in-app scene draft through the agent port, before anything is written', async () => {
    const state = makeState();
    setBody(state, STORM, '');
    setBody(state, LANDING, '');
    state.manifest.goals = [limit({ target: 500 })];
    const harness = createHarness({
      state,
      ports: createAgentPorts(),
      hooks: [hook({ event: 'tool.before', matcher: { tools: ['scene.draft'] }, onBlock: 'block' })],
    });
    const gateway = await mockGateway([
      transcript('Draft The Landing.', [
        steps({ tool: 'scene.draft', params: { doc: 'The Landing', instruction: 'Go on.', mode: 'draft' }, expect: 'drafted' }),
        answer('The hook stopped it.'),
      ]),
      prose('Brief: Go on.', words(600)),
    ]);
    const asked: PendingCard[] = [];
    const session = createAgentSession({
      harness,
      gateway,
      decide: async (card) => {
        asked.push(card);
        return { action: 'cancel' };
      },
      emit: () => {},
      sessionId: 'limits',
    });
    const report = await session.submit('Draft The Landing.');
    expect(asked[0]?.card.steps[0]?.error?.message).toContain('“Chapter 1” is 600 words, over the 500-word limit.');
    expect(getBody(state, LANDING)).toBe('');
    expect(report.status).toBe('cancelled');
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

  it('keeps a proven word-bound failure when a section exceeds the scan cap', () => {
    const state = makeState();
    setBody(state, STORM, '');
    setBody(state, LANDING, '');
    state.manifest.goals = [limit({ target: 3 })];
    const combined = hook({ event: 'tool.before', onBlock: 'block', handler: { kind: 'check', check: { kind: 'words', max: 3, limits: true } } });
    // A sibling document over the hook's 2,000,000-character cap makes the section scan raise.
    addDocument(state, { id: 'n_HUGE000001', parentId: CHAPTER_ONE, title: 'Huge', body: 'x'.repeat(2_000_001), now: OPENED });
    const outcome = createHookRunner([combined], { state }).run(
      input({ event: 'tool.before', params: { doc: LANDING, mode: 'draft' }, text: 'one two three four' }),
    );
    expect(outcome[0]?.decision).toEqual({ action: 'block', reason: 'The text is 4 words, over the 3 this hook allows.' });
  });

  it('keeps a proven section violation when another goal exceeds the scan cap', () => {
    const state = makeState();
    const INNER = 'n_INNER00001';
    const SMALL = 'n_SMALL00001';
    addFolder(state, { parentId: CHAPTER_ONE, title: 'Inner', now: OPENED, id: INNER });
    addDocument(state, { id: SMALL, parentId: INNER, title: 'Small', body: 'one two three four', now: OPENED });
    addDocument(state, { id: 'n_HUGE000001', parentId: CHAPTER_ONE, title: 'Huge', body: 'x'.repeat(2_000_001), now: OPENED });
    // The outer goal is listed first and raises while scanning; the inner goal's violation is already proven.
    state.manifest.goals = [limit({ nodeId: CHAPTER_ONE, target: 5 }), limit({ id: 'g_HGFEDCBJKM', nodeId: INNER, target: 3 })];
    const [run] = createHookRunner([hook()], { state }).run(input({ affected: [SMALL] }));
    // The outer goal's completed documents (LANDING 6, STORM 5, SMALL 4) already pass its target of 5: an at-least overrun,
    // followed by the inner goal's proven violation.
    expect(run?.decision).toEqual({
      action: 'context',
      text: '“Chapter 1” is at least 15 words, over the 5-word limit; “Inner” is 4 words, over the 3-word limit.',
    });
  });

  it('counts a call that names several documents or appends to notes as the project stands', () => {
    const state = makeState();
    state.manifest.goals = [limit({ target: 15 })];
    const prose = words(20);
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
  });

  it('reports a proven overrun inside one capped goal as an at-least violation', () => {
    const state = makeState();
    state.manifest.goals = [limit({ target: 5 })];
    addDocument(state, { id: 'n_HUGE000001', parentId: CHAPTER_ONE, title: 'Huge', body: 'x'.repeat(2_000_001), now: OPENED });
    const [run] = createHookRunner([hook()], { state }).run(input());
    expect(run?.decision).toEqual({ action: 'context', text: '“Chapter 1” is at least 11 words, over the 5-word limit.' });
  });

  it('keeps the scan error when the completed documents are within the target', () => {
    const state = makeState();
    state.manifest.goals = [limit({ target: 1000 })];
    addDocument(state, { id: 'n_HUGE000001', parentId: CHAPTER_ONE, title: 'Huge', body: 'x'.repeat(2_000_001), now: OPENED });
    const [run] = createHookRunner([hook()], { state }).run(input());
    expect(run?.decision).toMatchObject({ action: 'warn', reason: expect.stringContaining('The hook could not run') });
  });

  it('runs a limits-only check when the aggregate export text is over the prose cap', () => {
    const state = makeState();
    state.manifest.goals = [limit({ target: 5 })];
    addDocument(state, { id: 'n_OTHER00001', parentId: 'manuscript', title: 'Other chapter', body: 'x'.repeat(2_000_001), now: OPENED });
    const block = hook({ event: 'export.before', onBlock: 'block' });
    const [run] = createHookRunner([block], { state }).run({
      event: 'export.before',
      tool: 'export.compile',
      params: {},
      affected: [LANDING, 'n_OTHER00001'],
    });
    expect(run?.decision).toEqual({ action: 'block', reason: '“Chapter 1” is 11 words, over the 5-word limit.' });
  });

  it('defers an aggregate scan cap error until a combined check has run its section limits', () => {
    const state = makeState();
    state.manifest.goals = [limit({ target: 5 })];
    addDocument(state, { id: 'n_OTHER00001', parentId: 'manuscript', title: 'Other chapter', body: 'x'.repeat(2_000_001), now: OPENED });
    const combined = hook({ event: 'export.before', onBlock: 'block', handler: { kind: 'check', check: { kind: 'words', max: 20, limits: true } } });
    const [run] = createHookRunner([combined], { state }).run({
      event: 'export.before',
      tool: 'export.compile',
      params: {},
      affected: [LANDING, 'n_OTHER00001'],
    });
    expect(run?.decision).toEqual({ action: 'block', reason: '“Chapter 1” is 11 words, over the 5-word limit.' });
  });

  it('leaves a section that has no at-most goal or does not contain the touched document alone', () => {
    const state = makeState();
    state.manifest.goals = [limit({ nodeId: 'n_OTHERCELL', target: 1 })];
    expect(createHookRunner([hook()], { state }).run(input())[0]?.decision.action).toBe('allow');
    state.manifest.goals = [limit({ comparator: 'at-least', target: 1 })];
    expect(createHookRunner([hook()], { state }).run(input())[0]?.decision.action).toBe('allow');
  });
});
