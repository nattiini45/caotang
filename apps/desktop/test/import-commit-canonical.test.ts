/** Issue #950: prose Markdown committed by the shared import preview is already in the editor's canonical dialect. */

import { describe, expect, it } from 'vitest';

import { PREVIEW_HELPERS } from '../src/import-preview/helpers.js';
import { NO_EDITS, buildCommit, type CommitInput, type PreviewPlan } from '../src/import-preview/model.js';

function inputFor(body: string, kind?: 'screenplay'): CommitInput {
  const plan: PreviewPlan = {
    blocks: [],
    markers: [],
    tree: [{ id: 'scene-0', role: 'scene', title: 'A scene', startBlock: 0, endBlock: 0, words: 4, body, ...(kind === undefined ? {} : { kind }) }],
    counts: { words: 4, parts: 0, chapters: 1, scenes: 1, images: 0, comments: 0, footnotes: 0 },
    losses: [],
    flags: [],
  };
  return {
    plan,
    edits: NO_EDITS,
    destination: 'manuscript',
    mapping: {},
    statuses: [],
    labels: [],
    statusAnswers: {},
    labelAnswers: {},
    codexRows: [],
    codexAnswers: {},
    codexHeld: [],
    pictures: [],
  };
}

describe('the shared import commit and Markdown normalization (#950)', () => {
  it('commits prose Markdown in the editor’s canonical dialect', () => {
    const commit = buildCommit(inputFor('See *door* now.\n'), PREVIEW_HELPERS);
    expect(commit.params.nodes[1]).toMatchObject({ type: 'document', body: 'See _door_ now.\n' });
  });

  it('refuses a commit whose canonicalization loses a construct instead of hiding the loss', () => {
    const commit = buildCommit(inputFor('| a |\n| - |\n| b |\n'), PREVIEW_HELPERS);
    expect(commit.unkept).toEqual(['A scene']);
  });

  it('refuses a codex page whose canonicalization loses a construct', () => {
    const input = inputFor('A scene.\n');
    input.codexRows = [{ id: 'row', name: 'Mara', type: 'character', page: { title: 'Mara', body: '| a |\n| - |\n| b |\n' } }];
    input.codexAnswers = { row: { action: 'page' } };
    const commit = buildCommit(input, PREVIEW_HELPERS);
    expect(commit.unkept).toEqual(['Mara']);
  });

  it('normalizes list spelling and looseness before the one import write', () => {
    const commit = buildCommit(inputFor('* one\n* two\n'), PREVIEW_HELPERS);
    expect(commit.params.nodes[1]).toMatchObject({ body: '- one\n- two\n' });
  });

  it('escapes degraded task-list prose and keeps import picture refs intact', () => {
    const commit = buildCommit(inputFor('[todo] Call Mara.\n\nSee ![pier](import:markdown-image-0-1).\n'), PREVIEW_HELPERS);
    expect(commit.params.nodes[1]).toMatchObject({ body: '\\[todo] Call Mara.\n\nSee ![pier](import:markdown-image-0-1).\n' });
  });

  it('leaves a screenplay body alone and normalizes a codex page as prose Markdown', () => {
    const input = inputFor('INT. HOUSE *DAY*\n');
    input.plan.tree[0] = { ...input.plan.tree[0]!, kind: 'screenplay' };
    input.codexRows = [{ id: 'row', name: 'Mara', type: 'character', page: { title: 'Mara', body: 'See *door* now.\n' } }];
    input.codexAnswers = { row: { action: 'page' } };
    const commit = buildCommit(input, PREVIEW_HELPERS);
    expect(commit.params.nodes[1]).toMatchObject({ body: 'INT. HOUSE *DAY*\n' });
    expect(commit.params.codex?.pages?.[0]?.body).toBe('See _door_ now.\n');
  });

  it('normalizes a codex entry’s page before the entry cites it', () => {
    const input = inputFor('A scene.\n');
    input.codexRows = [{ id: 'row', name: 'Mara', type: 'character', page: { title: 'Mara', body: '[todo] Check.\n\nMara waits.\n' } }];
    const commit = buildCommit(input, PREVIEW_HELPERS);
    const body = commit.params.codex?.pages?.[0]?.body;
    expect(body).toBe('\\[todo] Check.\n\nMara waits.\n');
    expect(commit.params.codex?.entries?.[0]).toMatchObject({ page: 0, cite: { from: body?.indexOf('Mara'), quote: 'Mara' } });
  });

  it('finds a cite quote after Markdown spelling canonicalizes', () => {
    const input = inputFor('A scene.\n');
    input.codexRows = [{ id: 'row', name: '*light*', type: 'character', page: { title: 'Light', body: 'See *light* now.\n\n*light* waits.\n' } }];
    const commit = buildCommit(input, PREVIEW_HELPERS);
    const body = commit.params.codex?.pages?.[0]?.body;
    expect(body).toBe('See _light_ now.\n\n_light_ waits.\n');
    expect(commit.params.codex?.entries?.[0]).toMatchObject({ page: 0, cite: { from: body?.indexOf('_light_'), quote: '_light_' } });
  });

  it('finds a document cite after Markdown spelling canonicalizes', () => {
    const input = inputFor('See *light* now.\n');
    input.codexRows = [{ id: 'row', name: '*light*', type: 'character' }];
    const commit = buildCommit(input, PREVIEW_HELPERS);
    expect(commit.params.nodes[1]).toMatchObject({ body: 'See _light_ now.\n' });
    expect(commit.params.codex?.entries?.[0]).toMatchObject({ node: 1, cite: { from: 4, quote: '_light_' } });
    expect(commit.notices).toEqual([]);
  });
});
