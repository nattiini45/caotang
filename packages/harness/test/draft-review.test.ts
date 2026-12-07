import { describe, expect, it } from 'vitest';

import type { DraftFinding } from '@caotang/coherence';

import { continuityWhatIf, criticMessages, revisionBrief, reviewSceneDraft } from '../src/agent/draft-review.js';
import type { DraftPayload, Handoff } from '../src/agent/roles.js';
import { createProjectState } from '@caotang/store';

const finding = (checkId: string, factGroup: string): DraftFinding => ({
  checkId,
  type: 'test',
  severity: 'major',
  factGroup,
  evidence: [],
  message: `${checkId} on ${factGroup}`,
}) as unknown as DraftFinding;

const handoff: Handoff<DraftPayload> = {
  from: 'drafter',
  to: 'critic',
  docId: 'doc-1',
  revision: 3,
  agentPath: 'turn-1/scene.draft',
  payload: { text: 'The door was open.', words: 4, cut: false, brief: 'Write the cellar scene.' },
};

describe('criticMessages', () => {
  it('keeps the project and codex layers and never the prose tail or the history', () => {
    const messages = criticMessages({
      parts: [
        { layer: 'L1', text: 'project text' },
        { layer: 'L2', text: 'codex text' },
        { layer: 'L4', text: 'the prose tail' },
        { layer: 'L5', text: 'the story so far' },
        { layer: 'L6', text: 'earlier turns' },
      ],
      brief: 'Write the cellar scene.',
      node: { id: 'doc-1', title: 'Cellar', synopsis: 'A door sticks.', notes: 'The key is hidden.', children: [] } as never,
      draftText: 'The door was open.',
    });
    const user = messages[1]?.content ?? '';
    expect(user).toContain('project text');
    expect(user).toContain('codex text');
    expect(user).not.toContain('the prose tail');
    expect(user).not.toContain('the story so far');
    expect(user).not.toContain('earlier turns');
    expect(user).toContain('The brief:\nWrite the cellar scene.');
    expect(user).toContain('A door sticks.');
    expect(user).toContain('The key is hidden.');
    expect(typeof user === 'string' && user.endsWith('The draft:\nThe door was open.')).toBe(true);
    expect(messages[0]?.role).toBe('system');
  });

  it('leaves out the synopsis section when the document has neither', () => {
    const messages = criticMessages({
      parts: [],
      brief: 'brief',
      node: { id: 'doc-1', title: 'Cellar', synopsis: '', notes: '', children: [] } as never,
      draftText: 'text',
    });
    expect(messages[1]?.content ?? '').not.toContain('synopsis and notes');
  });
});

describe('continuityWhatIf', () => {
  it('scans a clone carrying the draft and diffs introduced findings', () => {
    const state = createProjectState({ tree: [], codex: [] } as never);
    state.documents.set('doc-1', { id: 'doc-1', body: 'the old body', revision: 3 });
    const seen: string[] = [];
    const scan = (scanState: typeof state, docId: string): readonly DraftFinding[] => {
      seen.push(scanState.documents.get(docId)?.body ?? '');
      return scanState.documents.get(docId)?.body === 'The door was open.' ? [finding('timeline.conflict', 'storm')] : [];
    };
    const report = continuityWhatIf(state, scan, 'doc-1', 'The door was open.');
    expect(report.introduced).toHaveLength(1);
    expect(seen).toEqual(['the old body', 'The door was open.']);
    // The store's state is never mutated.
    expect(state.documents.get('doc-1')?.body).toBe('the old body');
  });
});

describe('reviewSceneDraft', () => {
  const input = {
    parts: [],
    brief: 'Write the cellar scene.',
    node: { id: 'doc-1', title: 'Cellar', synopsis: '', notes: '', children: [] } as never,
    draftText: 'The door was open.',
  };
  const state = createProjectState({ tree: [], codex: [] } as never);
  const scan = (): readonly DraftFinding[] => [];

  it('returns a parsed critique and marks a high note serious', async () => {
    const review = await reviewSceneDraft(state, handoff, input, {
      criticComplete: async () => ({ text: JSON.stringify({ notes: [{ category: 'brief', severity: 'high', quote: 'q', note: 'n' }] }) }),
      scan,
    });
    expect(review.critique?.notes).toHaveLength(1);
    expect(review.critiqueError).toBeUndefined();
    expect(review.serious).toBe(true);
  });

  it('a malformed critique is a keyed error and never blocks the draft', async () => {
    const review = await reviewSceneDraft(state, handoff, input, {
      criticComplete: async () => ({ text: 'not json' }),
      scan,
    });
    expect(review.critique).toBeUndefined();
    expect(review.critiqueError).toContain('not valid JSON');
    expect(review.serious).toBe(false);
  });

  it('a throwing critic call is a keyed error too', async () => {
    const review = await reviewSceneDraft(state, handoff, input, {
      criticComplete: async () => {
        throw new Error('provider down');
      },
      scan,
    });
    expect(review.critiqueError).toBe('provider down');
  });
});

describe('revisionBrief', () => {
  it('appends the ticked notes as direction, and leaves a noteless brief untouched', () => {
    expect(revisionBrief('the brief', [])).toBe('the brief');
    const revised = revisionBrief('the brief', [{ id: 'x/n0', category: 'pov', severity: 'high', quote: 'q', note: 'the POV slips', suggestion: 'stay close to Anna' }]);
    expect(revised).toContain('the brief');
    expect(revised).toContain('the POV slips');
    expect(revised).toContain('stay close to Anna');
  });

  it('carries the introduced continuity findings to the reviser, or a continuity-only revision would have nothing to act on', () => {
    const revised = revisionBrief('the brief', [], [finding('timeline.conflict', 'the storm')]);
    expect(revised).toContain('(continuity,');
    expect(revised).toContain('the storm');
    // Notes and findings both ride when both are there.
    const both = revisionBrief('the brief', [{ id: 'x/n0', category: 'pov', severity: 'low', quote: 'q', note: 'the POV slips' }], [finding('timeline.conflict', 'the storm')]);
    expect(both).toContain('the POV slips');
    expect(both).toContain('the storm');
  });
});
