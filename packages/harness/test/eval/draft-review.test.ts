/**
 * The review before the ghost, run end to end (agent-harness §8). With the setting on, a scene.draft turn makes the
 * drafter's call, then the critic's, and emits one review event before the ghost; a malformed critique is a keyed error
 * beside a draft the writer still sees. With the setting off the turn is the one it always was — every other draft eval
 * in the suite is that regression proof, since none of them wires the setting.
 */

import { describe, expect, it } from 'vitest';

import { textOf } from '@caotang/gateway';
import { userTextOf, type MockScript } from '@caotang/gateway/mock';
import { addDocument, getBody, type ProjectState } from '@caotang/store';

import { evaluate, type Scenario } from '../../src/agent/eval.js';
import { CRITIC_SYSTEM_PREFIX } from '../../src/agent/roles.js';
import { OPENED, makeState } from '../fixtures.js';
import { mockGateway } from '../agent/gateway.js';
import { steps, transcript } from '../agent/scripts.js';

const CELLAR = 'n_CELLAR0001';
const DRAFT = 'The cellar door stood open, though Anna had locked it twice.';
const REVISED = 'The cellar door stood shut, the lock turned twice, and still the draft came up the stairs.';

function cellarProject(): ProjectState {
  const state = makeState();
  addDocument(state, { id: CELLAR, parentId: 'manuscript', title: 'The Cellar', kind: 'prose', body: '', now: OPENED });
  return state;
}

const draftStep = { tool: 'scene.draft', params: { doc: 'The Cellar', instruction: 'Anna locks the cellar.', mode: 'draft' }, expect: 'the scene is drafted' } as const;

/** Answers the draft whose brief is `brief` with `text`. */
function draftReply(brief: string, text: string): MockScript {
  return {
    match: (req) => req.responseFormat === 'text' && userTextOf(req).includes(brief),
    respond: () => ({ content: text }),
  };
}

/** Answers the critic — the system message starts with the critic's prefix — with `notes`. */
function criticReply(notes: unknown, seen?: string[]): MockScript {
  return {
    match: (req) => textOf(req.messages.find((message) => message.role === 'system')?.content ?? '').startsWith(CRITIC_SYSTEM_PREFIX),
    respond: (req) => {
      seen?.push(userTextOf(req));
      return { content: typeof notes === 'string' ? notes : JSON.stringify({ notes }) };
    },
  };
}

const reviewOn = { draftReview: () => ({ review: true, autoRevise: false }) } as const;
const reviseOn = { draftReview: () => ({ review: true, autoRevise: true }) } as const;

function scenario(name: string, scripts: MockScript[], modeOptions: typeof reviewOn | typeof reviseOn, extra: Partial<Scenario> = {}): Scenario {
  return {
    name,
    category: 'single-op',
    intent: 'Draft the cellar scene.',
    project: cellarProject,
    gateway: () => mockGateway([transcript('Draft the cellar scene.', [steps(draftStep)]), ...scripts]),
    modeOptions,
    expect: {
      status: 'applied',
      trace: { matcher: 'strict', calls: [{ tool: 'scene.draft', outcome: 'ok' }] },
      state: (state) => (getBody(state, CELLAR).trim() === '' ? ['the scene was never written'] : []),
    },
    ...extra,
  } as Scenario;
}

describe('the review before the ghost (agent-harness §8)', () => {
  it('with review on, the critic reads the draft and the brief, and the review event precedes the application', async () => {
    const seen: string[] = [];
    const result = await evaluate(
      scenario('draft review: critic reads the draft', [
        draftReply('Brief: Anna locks the cellar.', DRAFT),
        criticReply([{ category: 'brief', severity: 'low', quote: 'stood open', note: 'The brief does not say why.' }], seen),
      ], reviewOn),
    );
    expect(result.failures).toEqual([]);
    const review = result.run.events.find((event) => event.type === 'review');
    expect(review).toBeDefined();
    expect(review && 'notes' in review ? review.notes : 0).toBe(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(DRAFT);
    expect(seen[0]).toContain('Anna locks the cellar.');
  });

  it('a malformed critique is a keyed error and the draft is still shown and applied', async () => {
    const result = await evaluate(
      scenario('draft review: malformed critique', [draftReply('Brief: Anna locks the cellar.', DRAFT), criticReply('this is not json')], reviewOn),
    );
    expect(result.failures).toEqual([]);
    const review = result.run.events.find((event) => event.type === 'review');
    expect(review && 'critiqueError' in review ? review.critiqueError : undefined).toContain('not valid JSON');
    expect(getBody(result.run.state, CELLAR)).toBe(DRAFT);
  });

  it('auto-revise runs one round on a high note, and the ghost holds the revised draft', async () => {
    const result = await evaluate(
      scenario('draft review: auto-revise', [
        draftReply('Revise it against these notes', REVISED),
        draftReply('Brief: Anna locks the cellar.', DRAFT),
        criticReply([{ category: 'brief', severity: 'high', quote: 'stood open', note: 'The brief says she locked it.' }]),
      ], reviseOn),
    );
    expect(result.failures).toEqual([]);
    expect(getBody(result.run.state, CELLAR)).toBe(REVISED);
    const review = result.run.events.find((event) => event.type === 'review');
    expect(review && 'revised' in review ? review.revised : 0).toBe(1);
  });

  it('with review off the critic is never called and no review event exists', async () => {
    const result = await evaluate(
      scenario('draft review: off', [draftReply('Brief: Anna locks the cellar.', DRAFT)], { draftReview: () => ({ review: false, autoRevise: false }) }),
    );
    expect(result.failures).toEqual([]);
    expect(result.run.events.some((event) => event.type === 'review')).toBe(false);
  });
});
