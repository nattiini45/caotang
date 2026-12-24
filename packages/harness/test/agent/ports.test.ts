/**
 * The injected port implementations, called through the real harness with the proposal the loop
 * would have staged. Each one is checked for the writes it makes, the refusals it gives before a
 * write, and the undo it leaves behind.
 */

import { describe, expect, it } from 'vitest';

import { err, ok } from '@caotang/bus';
import { getBody, setBody, type ProjectState } from '@caotang/store';

import { sceneDraftPort } from '../../src/agent/ports/write-ports.js';
import { createAgentPorts, type Harness, type PlanStep } from '../../src/index.js';
import type { PortContext } from '../../src/types.js';
import { checkedHarness, FRIEND, LANDING, LANDING_BODY, makeState, refusalOf, snapshotOf, STORM, valueOf } from '../fixtures.js';

type Permission = { readonly approvedPlan?: boolean; readonly confirmed?: boolean };

function harnessFor(state = makeState()): Harness {
  return checkedHarness({ state, ports: createAgentPorts(), clock: () => 1 });
}

interface CallOptions {
  /** The call's approval; `false` sends none. Default: confirmed. */
  readonly permission?: Permission | false;
  /** A change to the project after the proposal was staged and before the call. */
  readonly prepare?: (state: ProjectState) => void;
}

let calls = 0;

/** One call on a fresh project, with the proposal the loop would have staged for it, and whether the project is as it was. */
function staged(name: string, params: Record<string, unknown>, proposal?: unknown, options: CallOptions = {}) {
  const state = makeState();
  const harness = harnessFor(state);
  options.prepare?.(state);
  const before = snapshotOf(state);
  calls += 1;
  const permission = options.permission ?? { confirmed: true };
  const outcome = harness.call(
    { name, callId: `${name}-${calls}`, params, ...(proposal === undefined ? {} : { proposal }) },
    { turnId: `turn-${calls}`, ...(permission === false ? {} : { permission }) },
  );
  return { state, harness, outcome, unchanged: () => snapshotOf(state) === before };
}

interface Refused extends CallOptions {
  readonly name: string;
  readonly tool: string;
  readonly params: Record<string, unknown>;
  readonly proposal?: unknown;
  /** What the refusal must match. */
  readonly error: Record<string, unknown>;
}

function refusesAndWritesNothing(row: Refused): void {
  const { outcome, unchanged } = staged(row.tool, row.params, row.proposal, row);
  expect(refusalOf(outcome)).toMatchObject(row.error);
  expect(unchanged()).toBe(true);
}

/** The preflight of a plan on the fixture project. */
function preflight(...steps: PlanStep[]) {
  const checked = harnessFor().previewPlan({ steps });
  if (!checked.ok) throw new Error(`the plan was refused: ${checked.error.message}`);
  return checked.value;
}

const DRAFT = { mode: 'draft', instruction: 'Open.' };
const CONTINUE = { mode: 'continue', instruction: 'Go on.' };
const message = (text: string) => ({ message: expect.stringContaining(text) });

describe('codex.read', () => {
  it('reads the codex by query, through codexRead, and says how many it returned of how many it matched', () => {
    const value = valueOf(staged('codex.read', { query: 'elena' }, undefined, { permission: false }).outcome);
    expect((value.data['entries'] as { name: string }[]).map((item) => item.name)).toEqual(['Elena']);
    expect(value.summary).toBe('read 1 of 1 codex entry');
  });

  it('reads a blank query as no query, since a model sends an empty string for a filter it does not want', () => {
    const value = valueOf(staged('codex.read', { query: ' ', type: 'all' }, undefined, { permission: false }).outcome);
    expect(value.summary).toBe(valueOf(staged('codex.read', {}, undefined, { permission: false }).outcome).summary);
  });

  it('answers an empty match as a result, with the note that says what to do next', () => {
    expect(valueOf(staged('codex.read', { query: 'nobody-here' }, undefined, { permission: false }).outcome).notes?.[0]).toContain('codex.write');
  });
});

describe('scene.draft', () => {
  it('draft mode writes the text into an empty document, reads it back, and one undo puts it back', () => {
    const { state, harness, outcome, unchanged } = staged('scene.draft', { doc: FRIEND, ...DRAFT }, { text: 'The ferry came in.', words: 4, revision: 0 });
    const { undoGroupId } = valueOf(outcome);
    expect(state.documents.get(FRIEND)?.body).toBe('The ferry came in.');
    expect(undoGroupId).toBeDefined();
    harness.undo.undo(undoGroupId as string);
    expect(unchanged()).toBe(true);
  });

  it('continue mode appends after a paragraph break, so the join reads as a new paragraph', () => {
    const { state, outcome } = staged('scene.draft', { doc: STORM, ...CONTINUE }, { text: 'The keeper rowed out.', words: 4, revision: 0 });
    valueOf(outcome);
    expect(state.documents.get(STORM)?.body).toBe('Rain.\n\n***\n\nThe lamp failed.\n\nThe keeper rowed out.');
  });

  it('rewrite_selection resolves the anchor and replaces exactly the resolved range', () => {
    const selection = { from: 0, to: 9, exact: 'The ferry', prefix: '', suffix: ' was late', capturedRevision: 0 };
    const { state, outcome } = staged('scene.draft', { doc: LANDING, mode: 'rewrite_selection', instruction: 'Tighten.', selection }, { text: 'A boat', words: 2, revision: 0 });
    valueOf(outcome);
    expect(state.documents.get(LANDING)?.body).toBe(`A boat${LANDING_BODY.slice(9)}`);
  });

  it.each<Refused>([
    {
      name: 'draft mode refuses a document that already has text',
      tool: 'scene.draft',
      params: { doc: STORM, ...DRAFT },
      proposal: { text: 'Rain.', words: 1, revision: 0 },
      error: message('mode draft needs an empty document'),
    },
    {
      name: 'rewrite_selection refuses an anchor whose text has moved, and names it as an anchor ask-back',
      tool: 'scene.draft',
      params: { doc: LANDING, mode: 'rewrite_selection', instruction: 'Tighten.', selection: { from: 0, to: 5, exact: 'ghost', prefix: '', suffix: '', capturedRevision: 0 } },
      proposal: { text: 'x', words: 1, revision: 0 },
      error: { details: { askBackCode: 'anchor_unresolvable' } },
    },
    {
      name: 'applies the revision the draft was staged against: a document changed since is a conflict',
      tool: 'scene.draft',
      params: { doc: STORM, ...CONTINUE },
      proposal: { text: 'He rows out.', words: 3, revision: 0 },
      // The user types into the storm after the draft was staged against revision 0.
      prepare: (state) => setBody(state, STORM, 'Rain.\n\n***\n\nThe lamp failed.\n\nThe user typed this.'),
      error: { code: 'revision-conflict', details: { expectedRevision: 0, actualRevision: 1 } },
    },
    {
      name: 'refuses a call the loop staged nothing for',
      tool: 'scene.draft',
      params: { doc: FRIEND, ...DRAFT },
      error: message('has no drafted text to apply'),
    },
    {
      name: 'refuses an empty draft before any write',
      tool: 'scene.draft',
      params: { doc: FRIEND, ...DRAFT },
      proposal: { text: '  ', words: 0, revision: 0 },
      error: message('the draft is empty'),
    },
    {
      name: 'is a write-confirm tool: a bare call without an approval is refused by the gate',
      tool: 'scene.draft',
      params: { doc: FRIEND, ...DRAFT },
      proposal: { text: 'Open.', words: 1, revision: 0 },
      permission: false,
      error: { code: 'permission-denied' },
    },
    {
      name: 'refuses a draft the provider cut at its output limit, unless the call carries the acceptance',
      tool: 'scene.draft',
      params: { doc: FRIEND, ...DRAFT },
      proposal: { text: 'The ferry came in', words: 3, revision: 0, cut: true },
      error: message('cut off'),
    },
  ])('$name, and writes nothing', refusesAndWritesNothing);
});

describe('scene.draft: a mode outside its verb table', () => {
  /** A direct port context whose inherited dispatch applies the range replacement to the state, as `editor.replaceRange` does. */
  function portContextWithReplace(state: ProjectState): PortContext {
    return {
      state,
      turnId: 'turn-port-mode',
      proposal: { text: 'A boat', words: 2, revision: 0 },
      dispatch: () => err({ code: 'internal', message: 'not used in this test' }),
      dispatchInherited: (name, params) => {
        const docId = String(params['docId']);
        const range = params['range'] as { readonly from: number; readonly to: number };
        const body = getBody(state, docId);
        setBody(state, docId, `${body.slice(0, range.from)}${String(params['text'])}${body.slice(range.to)}`);
        return ok({
          commandId: 'cmd_PORT000001',
          name,
          params,
          result: undefined,
          grant: { risk: 'write-confirm', via: 'confirm-card', requiresUserConfirm: true },
          affected: [],
          postconditions: [],
        });
      },
      dispatchAsync: async () => err({ code: 'internal', message: 'not used in this test' }),
      recordEffect: () => undefined,
      logRow: () => undefined,
    };
  }

  it.each(['constructor', 'toString'])('reports a mode %s as a plain draft, never a value inherited from the verb table', (mode) => {
    const state = makeState();
    const selection = { from: 0, to: 9, exact: 'The ferry', prefix: '', suffix: ' was late', capturedRevision: 0 };
    const outcome = valueOf(sceneDraftPort({ doc: LANDING, mode, instruction: 'Tighten.', selection }, portContextWithReplace(state)));
    expect(outcome.summary).toBe('drafted "The Landing" (2 words)');
    expect(state.documents.get(LANDING)?.body).toBe(`A boat${LANDING_BODY.slice(9)}`);
  });
});

describe('the mode rule at a plan preflight (agent-harness §2, §3)', () => {
  it('refuses a draft that would replace a scene with text, so the plan card cannot approve it, and names the choice the card offers', () => {
    const checked = preflight({ tool: 'scene.draft', params: { doc: STORM, ...DRAFT }, expect: 'drafted' });
    expect(checked.ok).toBe(false);
    const step = checked.steps[0];
    expect(step?.status).toBe('refused');
    expect(step?.error?.message).toContain('mode draft needs an empty document, and this one already has');
    expect(step?.error?.correctiveHint).toBe('set mode to continue to add to the end, or select a passage to rewrite it');
  });

  it('passes a draft into an empty scene, and a continue into a scene with text', () => {
    const checked = preflight(
      { tool: 'scene.draft', params: { doc: FRIEND, ...DRAFT }, expect: 'drafted' },
      { tool: 'scene.draft', params: { doc: STORM, ...CONTINUE }, expect: 'continued' },
    );
    expect(checked.ok).toBe(true);
  });

  it('the same refusal comes from the call, so a plan and its apply agree', () => {
    refusesAndWritesNothing({
      name: 'the call',
      tool: 'scene.draft',
      params: { doc: STORM, ...DRAFT },
      proposal: { text: 'Rain.', words: 1, revision: 0 },
      error: message('mode draft needs an empty document'),
    });
  });
});

describe('synopsis.fill', () => {
  it('writes every synopsis, and reports a create for an empty one and a replace for an existing one', () => {
    const { state, outcome } = staged('synopsis.fill', { docs: [LANDING, STORM] }, { items: [{ docId: LANDING, synopsis: 'Elena returns.' }, { docId: STORM, synopsis: 'The lamp fails.' }] });
    expect(valueOf(outcome).data['rows']).toEqual([
      { doc: { id: LANDING, title: 'The Landing' }, action: 'replace', words: 2 },
      { doc: { id: STORM, title: 'The Storm' }, action: 'create', words: 3 },
    ]);
    expect(state.manifest.tree.find((node) => node.id === LANDING)?.synopsis).toBe('Elena returns.');
  });

  it.each<Refused>([
    {
      name: 'refuses the whole batch when one document cannot be found',
      tool: 'synopsis.fill',
      params: { docs: [LANDING, 'Missing chapter'] },
      proposal: { items: [{ docId: LANDING, synopsis: 'x' }] },
      error: message('batch refused'),
    },
    {
      name: 'refuses a synopsis over the project limit before the first write',
      tool: 'synopsis.fill',
      params: { docs: [LANDING] },
      proposal: { items: [{ docId: LANDING, synopsis: 'x'.repeat(2001) }] },
      error: { code: 'limit-exceeded' },
    },
    {
      name: 'refuses a batch the provider cut at its output limit, unless the call carries the acceptance',
      tool: 'synopsis.fill',
      params: { docs: [LANDING] },
      proposal: { items: [{ docId: LANDING, synopsis: 'Elena returns.' }], cut: true },
      error: message('cut off'),
    },
  ])('$name, and writes none of it', refusesAndWritesNothing);
});

describe('continuity.scan', () => {
  it('returns the staged findings as data, and writes nothing', () => {
    const findings = [{ aspect: 'timeline', severity: 'minor', docs: ['The Storm'], quote: 'The lamp failed.', note: 'Check the order.' }];
    const { outcome, unchanged } = staged('continuity.scan', { aspects: ['timeline'] }, { findings }, { permission: false });
    expect(valueOf(outcome).data['findings']).toEqual(findings);
    expect(unchanged()).toBe(true);
  });

  it('refuses a findings proposal that is not in the findings shape', () => {
    refusalOf(staged('continuity.scan', {}, { findings: [{ aspect: 'weather' }] }, { permission: false }).outcome);
  });
});

describe('a plan step that targets a node deleted between planning and apply (bus-05-agent)', () => {
  it.each([
    ['a `scene.draft` step on a removed document', { tool: 'scene.draft', params: { doc: 'The Ghost Chapter', ...DRAFT }, expect: 'drafted' }],
    ['a `shots.derive` step on a removed scene', { tool: 'shots.derive', params: { doc: 'The Ghost Chapter', granularity: 'key-shots' }, expect: 'derived' }],
  ])('refuses %s at preflight, so the card never promises a step that cannot run', (_name, step) => {
    const checked = preflight(step);
    expect(checked.ok).toBe(false);
    expect(checked.steps[0]?.status).toBe('refused');
    expect(checked.steps[0]?.error?.code).toBe('not-found');
    expect(checked.steps[0]?.error?.message).toContain('The Ghost Chapter');
  });

  // The creator (doc.import) always creates a node, so a later step that names it is deferred rather than refused (plan §2).
  const creator: PlanStep = { tool: 'doc.import', params: { parent: 'Chapter 2', title: 'The Ghost Chapter', body: 'A new scene.' }, expect: 'imported' };

  it('still defers a step that targets a scene an earlier step of the same plan may create, so the card may be approved', () => {
    const checked = preflight(creator, { tool: 'scene.draft', params: { doc: 'The Ghost Chapter', ...DRAFT }, expect: 'drafted' });
    expect(checked.ok).toBe(true);
    expect(checked.steps[0]?.status).toBe('ready');
    expect(checked.steps[1]?.status).toBe('deferred');
  });

  it('defers an ambiguous name the same way when an earlier step may create, and refuses it when none does', () => {
    // "The" prefix-matches every fixture document, so the lookup is refused as ambiguous — a lookup failure like a not-found.
    const ambiguous = { tool: 'scene.draft', params: { doc: 'The', ...DRAFT }, expect: 'drafted' };
    const withCreator = preflight(creator, ambiguous);
    expect(withCreator.ok).toBe(true);
    expect(withCreator.steps[1]?.status).toBe('deferred');
    expect(withCreator.steps[1]?.error?.code).toBe('invalid-params');

    const withoutCreator = preflight(ambiguous);
    expect(withoutCreator.ok).toBe(false);
    expect(withoutCreator.steps[0]?.status).toBe('refused');
    expect(withoutCreator.steps[0]?.error?.code).toBe('invalid-params');
  });

  it('defers an ambiguous name a batch tool names too, and refuses it when none does', () => {
    // `meta.set` is a batch, so its refusal wraps the per-op failure in `invalid-params`; the ambiguity has to survive that wrapping.
    const ambiguous = { tool: 'meta.set', params: { targets: ['The'], keywords_add: ['night'] }, expect: 'marked' };
    const withCreator = preflight(creator, ambiguous);
    expect(withCreator.ok).toBe(true);
    expect(withCreator.steps[1]?.status).toBe('deferred');

    const withoutCreator = preflight(ambiguous);
    expect(withoutCreator.ok).toBe(false);
    expect(withoutCreator.steps[0]?.status).toBe('refused');
    expect(withoutCreator.steps[0]?.error?.code).toBe('invalid-params');
  });
});

describe('the cut rule of the model-backed write ports (agent-harness §8)', () => {
  it('refuses Ink the provider cut at its output limit on a direct dialogue.draft call, and writes nothing', () => {
    refusesAndWritesNothing({
      name: 'dialogue.draft',
      tool: 'dialogue.draft',
      params: { doc: STORM, instruction: 'A thank-you.' },
      proposal: { ink: ['=== reply ===', 'Thanks for the drink.', '-> END'].join('\n'), revision: 0, cut: true },
      permission: { approvedPlan: true },
      error: message('cut off'),
    });
  });
});
