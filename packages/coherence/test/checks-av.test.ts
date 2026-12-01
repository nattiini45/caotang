/**
 * The AV script checks in the closed registry (av-script.md §7): untimed segments, unknown speakers and runtime overrun.
 * The fixtures use real show folders and episode documents, so the assembly — nearest show settings, cue vocabulary,
 * codex resolution and totals — is tested with the checks rather than mocked away.
 */

import { addDocument, addNode, type ProjectState } from '@caotang/store';
import { describe, expect, it } from 'vitest';

import { assembleInput, emptyCoherenceFile, runChecks, runDeterministic, type CoherenceFile } from '../src/index.js';

import { LATER, NOW, buildState, detect, entry } from './fixtures.js';

const CHECKS = ['av.untimed-segment', 'av.speaker-unknown', 'av.runtime-overrun'] as const;
const SHOW = 'n_SHOW000001';
const EPISODE = 'n_EPISODE001';

interface EpisodeSpec {
  readonly body: string;
  readonly targetRuntimeSec?: number;
  readonly cueVocabulary?: readonly string[];
  readonly entries?: Parameters<typeof buildState>[0]['entries'];
}

function avState(spec: EpisodeSpec): ProjectState {
  const state = buildState({ scenes: [{ id: 'scene', title: 'Scene', body: 'A quiet room.' }], entries: spec.entries ?? [] });
  const chapter = addNode(state, { id: 'n_CHAPTER001', parentId: 'manuscript', title: 'Chapter', type: 'folder', now: NOW });
  const show = addNode(state, { id: SHOW, parentId: chapter.id, title: 'The show', type: 'folder', kind: 'show', now: NOW });
  show.showMeta = {
    ...(spec.targetRuntimeSec === undefined ? {} : { targetRuntimeSec: spec.targetRuntimeSec }),
    ...(spec.cueVocabulary === undefined ? {} : { cueVocabulary: [...spec.cueVocabulary] }),
  };
  addDocument(state, { id: EPISODE, parentId: SHOW, title: 'Episode 1', kind: 'av-script', body: spec.body, now: NOW });
  return state;
}

function run(state: ProjectState, ids: readonly string[] = [...CHECKS]) {
  const { input } = assembleInput(state, emptyCoherenceFile(), { detector: detect });
  return runChecks(input, ids as never);
}

describe('av.untimed-segment (av-script.md §7)', () => {
  it('reports a cue-only segment as untimed and leaves a timed segment alone', () => {
    const state = avState({ body: '## Music\nMUSIC: Theme\n## Spoken\nHOST: Hello [0:05]\n' });
    const out = run(state, ['av.untimed-segment']);
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]).toMatchObject({
      checkId: 'av.untimed-segment',
      type: 'untimed-segment',
      severity: 'info',
      evidence: [{ docId: EPISODE, quote: '## Music', from: 0, to: 8 }],
    });
    expect(out.drafts[0]?.message).toBe(
      'The segment "Music" in the episode "Episode 1" is untimed, so it is left out of the episode total. Add a duration to a line or cue, or write speech the speech-rate estimate can time.',
    );
  });

  it('reports an untimed opening segment without leaking its positional id into the message', () => {
    const state = avState({ body: 'A note with no timing.\n## Spoken\nHOST: Hello [0:05]\n' });
    const out = run(state, ['av.untimed-segment']);
    expect(out.drafts[0]?.message).toContain('The opening segment of the episode "Episode 1" is untimed');
    expect(out.drafts[0]?.message).not.toContain('segment-0');
  });

  it('calls a bare mid-episode heading an untitled segment at its line, not the opening segment', () => {
    const state = avState({ body: '## Music\nMUSIC: Theme\n##\nMUSIC: Bridge\n' });
    const out = run(state, ['av.untimed-segment']);
    const bare = out.drafts.find((draft) => draft.message.includes('untitled segment'));
    expect(bare?.message).toContain('The untitled segment at line 3 of the episode "Episode 1" is untimed');
    expect(bare?.messageRef?.id).toBe('coherence.av.untimedUnnamedSegment');
    expect(out.drafts.some((draft) => draft.messageRef?.id === 'coherence.av.untimedOpeningSegment')).toBe(false);
  });

  it('keeps the untimed fact group stable when a heading above moves the segment number', () => {
    const cue = 'MUSIC: Theme <!-- lineId: sc_0123456789 -->';
    const before = run(avState({ body: `## Main\n${cue}\n` }), ['av.untimed-segment']).drafts[0]?.factGroup;
    const after = run(avState({ body: `## Intro\nNARRATION: Words [0:01]\n## Main\n${cue}\n` }), ['av.untimed-segment']).drafts[0]?.factGroup;
    expect(before).toBeDefined();
    expect(after).toBe(before);
  });

  it('does not report a cue-only segment when its cue declares a duration', () => {
    const state = avState({ body: '## Music\nMUSIC: Theme [0:05]\n' });
    expect(run(state, ['av.untimed-segment']).drafts).toEqual([]);
  });
});

describe('av.speaker-unknown (av-script.md §7)', () => {
  it('warns once for a speaker no codex character matches and offers both fixes', () => {
    const state = avState({ body: 'Ravi: Hello [0:02]\nRavi: Again [0:02]\n' });
    const out = run(state, ['av.speaker-unknown']);
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]).toMatchObject({ checkId: 'av.speaker-unknown', type: 'unresolved-speaker', severity: 'warning' });
    expect(out.drafts[0]?.evidence.map((passage) => passage.quote)).toEqual(['Ravi: Hello [0:02]', 'Ravi: Again [0:02]']);
    expect(out.drafts[0]?.message).toBe(
      'The speaker "Ravi" in the episode "Episode 1" matches no codex character. Add Ravi to the codex, or add the label to the show\'s cue vocabulary if it was meant as a cue.',
    );
  });

  it('raises nothing for a codex character or for a label in the show cue vocabulary', () => {
    const state = avState({
      body: 'Maya: Hello [0:02]\nBED: Rain [0:02]\n',
      cueVocabulary: ['bed'],
      entries: [entry('c_MAYA000001', 'Maya')],
    });
    expect(run(state, ['av.speaker-unknown']).drafts).toEqual([]);
  });
});

describe('av.runtime-overrun (av-script.md §7)', () => {
  it('does not fire under or exactly at the target', () => {
    const body = 'HOST: Hello [0:10]\n';
    expect(run(avState({ body, targetRuntimeSec: 11 }), ['av.runtime-overrun']).drafts).toEqual([]);
    expect(run(avState({ body, targetRuntimeSec: 10 }), ['av.runtime-overrun']).drafts).toEqual([]);
  });

  it('warns over the target and says when every timing is declared', () => {
    const out = run(avState({ body: 'HOST: Hello [0:10]\n', targetRuntimeSec: 9 }), ['av.runtime-overrun']);
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]).toMatchObject({ checkId: 'av.runtime-overrun', type: 'runtime-overrun', severity: 'warning' });
    expect(out.drafts[0]?.evidence[0]).toMatchObject({ docId: EPISODE, quote: 'HOST: Hello [0:10]\n' });
    expect(out.drafts[0]?.message).toBe(
      'The episode "Episode 1" runs 10 seconds against its 9-second target, 1 second over. All timings in the total are declared. Cut the episode, raise the target, or declare timings.',
    );
  });

  it('writes one second in the singular', () => {
    const out = run(avState({ body: 'HOST: Hello [0:01]\n', targetRuntimeSec: 0.5 }), ['av.runtime-overrun']);
    expect(out.drafts[0]?.message).toContain('runs 1 second against its 0.5-second target, 0.5 seconds over.');
  });

  it('names the segments whose timings are speech-rate estimates', () => {
    const out = run(avState({ body: '## Intro\nHOST: one two three\n', targetRuntimeSec: 1 }), ['av.runtime-overrun']);
    expect(out.drafts[0]?.message).toBe(
      'The episode "Episode 1" runs 1.2 seconds against its 1-second target, 0.2 seconds over. The total uses speech-rate estimates in the segment "Intro". Cut the episode, raise the target, or declare timings.',
    );
  });

  it('does not fire when the excess rounds away at the totals precision', () => {
    expect(run(avState({ body: 'HOST: one two three\n', targetRuntimeSec: 1.1995 }), ['av.runtime-overrun']).drafts).toEqual([]);
  });

  it('does not fire without a declared target', () => {
    expect(run(avState({ body: 'HOST: Hello [0:10]\n' }), ['av.runtime-overrun']).drafts).toEqual([]);
  });
});

describe('the AV checks in a deterministic run', () => {
  it('reads an episode a document scope names and leaves it out of another document\'s scope', () => {
    const state = avState({ body: '## Music\nMUSIC: Theme\n' });
    const inScope = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'doc', docIds: [EPISODE] }, checks: [...CHECKS], now: NOW, detector: detect });
    expect(inScope.file.findings.filter((finding) => finding.checkId === 'av.untimed-segment')).toHaveLength(1);

    const outOfScope = runDeterministic(state, inScope.file, { scope: { mode: 'doc', docIds: ['scene'] }, checks: [...CHECKS], now: LATER, detector: detect });
    expect(outOfScope.file.findings.filter((finding) => finding.checkId === 'av.untimed-segment' && finding.status === 'open')).toHaveLength(1);
  });

  it('upserts a finding for an episode in a show and clears it when the cause is fixed', () => {
    const state = avState({ body: '## Music\nMUSIC: Theme\n' });
    const file: CoherenceFile = emptyCoherenceFile();
    const first = runDeterministic(state, file, { scope: { mode: 'full' }, checks: [...CHECKS], now: NOW, detector: detect });
    expect(first.file.findings.filter((finding) => finding.checkId === 'av.untimed-segment')).toHaveLength(1);

    const record = state.documents.get(EPISODE);
    if (record === undefined) throw new Error('fixture episode missing');
    record.body = '## Music\nMUSIC: Theme [0:05]\n';
    record.revision += 1;
    const second = runDeterministic(state, first.file, { scope: { mode: 'full' }, checks: [...CHECKS], now: LATER, detector: detect });
    expect(second.file.findings.filter((finding) => finding.checkId === 'av.untimed-segment' && finding.status === 'open')).toEqual([]);
  });
});
