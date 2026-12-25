/**
 * `draft.placeholders`: the declared placeholder and gaps sweep (coherence.md §5.1). Literal markers only, at a word
 * edge, one finding per document and marker, with the English message and its message reference.
 */
import { describe, expect, it } from 'vitest';

import { DETERMINISTIC_CHECK_IDS, assembleInput, emptyCoherenceFile, runChecks, type CoherenceFile } from '../src/index.js';

import { buildState, detect } from './fixtures.js';

const file: CoherenceFile = emptyCoherenceFile();

function draftsOf(scenes: readonly { id: string; title: string; body: string }[]) {
  const state = buildState({ scenes, entries: [] });
  const { input } = assembleInput(state, file, { detector: detect });
  return runChecks(input, ['draft.placeholders']).drafts;
}

describe('the placeholder sweep', () => {
  it('is part of the deterministic registry', () => {
    expect(DETERMINISTIC_CHECK_IDS).toContain('draft.placeholders');
  });

  it('finds each declared marker once per document, whatever the capitals', () => {
    const drafts = draftsOf([
      { id: 'one', title: 'Summary', body: 'Signed by [Party to confirm] on ntd: 3. TODO: add the figure. tbd. XX witnesses. [insert date] ____' },
    ]);
    expect(drafts.map((draft) => draft.factGroup).sort()).toEqual([
      'one|placeholder:blank-underline',
      'one|placeholder:insert-field',
      'one|placeholder:ntd',
      'one|placeholder:party-to-confirm',
      'one|placeholder:tbd',
      'one|placeholder:todo',
      'one|placeholder:xx',
    ]);
    for (const draft of drafts) {
      expect(draft.checkId).toBe('draft.placeholders');
      expect(draft.type).toBe('placeholder');
      expect(draft.severity).toBe('warning');
    }
  });

  it('quotes the verbatim line around the marker in the body projection’s offsets', () => {
    const body = 'First line.\nSigned by [Party to confirm] today.\nLast line.';
    const [draft] = draftsOf([{ id: 'one', title: 'Summary', body }]);
    const evidence = draft?.evidence[0];
    expect(evidence?.docId).toBe('one');
    expect(evidence?.quote).toContain('[Party to confirm]');
    expect(evidence?.quote).toBe(body.slice(evidence?.from ?? 0, evidence?.to ?? 0));
  });

  it('never fires inside a longer word, and fires once per marker in one document', () => {
    const drafts = draftsOf([
      { id: 'one', title: 'Summary', body: 'The XXL mastodon TODOS stayed. Then TODO came again: TODO.' },
      { id: 'two', title: 'Clean', body: 'Nothing unfinished is left here.' },
    ]);
    expect(drafts.map((draft) => draft.factGroup)).toEqual(['one|placeholder:todo']);
  });

  it('states the finding in plain words and carries a message reference', () => {
    const [draft] = draftsOf([{ id: 'one', title: 'Summary', body: 'Still TODO here.' }]);
    expect(draft?.message).toBe('"Summary" still contains the placeholder "TODO"');
    expect(draft?.messageRef).toEqual({
      id: 'coherence.draft.placeholder',
      message: '"{sceneTitle}" still contains the placeholder "{marker}"',
      values: { sceneTitle: 'Summary', marker: 'TODO' },
    });
    expect(draft?.expected).toBe('the placeholder filled in or removed');
  });
});
