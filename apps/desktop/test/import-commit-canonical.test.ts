/** Issue #950: prose Markdown committed by the shared import preview is already in the editor's canonical dialect. */

import { describe, expect, it } from 'vitest';

import type { CommitInput, PreviewPlan } from '../src/import-preview/model.js';
import { commitOf } from './support/import-preview.js';

/** A plan of one scene with this body. */
function planFor(body: string, kind?: 'screenplay'): PreviewPlan {
  return {
    blocks: [],
    markers: [],
    tree: [{ id: 'scene-0', role: 'scene', title: 'A scene', startBlock: 0, endBlock: 0, words: 4, body, ...(kind === undefined ? {} : { kind }) }],
    counts: { words: 4, parts: 0, chapters: 1, scenes: 1, images: 0, comments: 0, footnotes: 0 },
    losses: [],
    flags: [],
  };
}

const commitFor = (body: string, input: Partial<CommitInput> = {}, kind?: 'screenplay'): ReturnType<typeof commitOf> => commitOf(planFor(body, kind), input);

describe('the shared import commit and Markdown normalization (#950)', () => {
  it('commits prose Markdown in the editor’s canonical dialect', () => {
    const commit = commitFor('See *door* now.\n');
    expect(commit.params.nodes[1]).toMatchObject({ type: 'document', body: 'See _door_ now.\n' });
  });

  it('refuses a commit whose canonicalization loses a construct instead of hiding the loss', () => {
    const commit = commitFor('| a |\n| - |\n| b |\n');
    expect(commit.unkept).toEqual(['A scene']);
  });

  it('refuses a codex page whose canonicalization loses a construct', () => {
    const commit = commitFor('A scene.\n', {
      codexRows: [{ id: 'row', name: 'Mara', type: 'character', page: { title: 'Mara', body: '| a |\n| - |\n| b |\n' } }],
      codexAnswers: { row: { action: 'page' } },
    });
    expect(commit.unkept).toEqual(['Mara']);
  });

  it('normalizes list spelling and looseness before the one import write', () => {
    const commit = commitFor('* one\n* two\n');
    expect(commit.params.nodes[1]).toMatchObject({ body: '- one\n- two\n' });
  });

  it('escapes degraded task-list prose and keeps import picture refs intact', () => {
    const commit = commitFor('[todo] Call Mara.\n\nSee ![pier](import:markdown-image-0-1).\n');
    expect(commit.params.nodes[1]).toMatchObject({ body: '\\[todo] Call Mara.\n\nSee ![pier](import:markdown-image-0-1).\n' });
  });

  it('leaves a screenplay body alone and normalizes a codex page as prose Markdown', () => {
    const commit = commitFor('INT. HOUSE *DAY*\n', {
      codexRows: [{ id: 'row', name: 'Mara', type: 'character', page: { title: 'Mara', body: 'See *door* now.\n' } }],
      codexAnswers: { row: { action: 'page' } },
    }, 'screenplay');
    expect(commit.params.nodes[1]).toMatchObject({ body: 'INT. HOUSE *DAY*\n' });
    expect(commit.params.codex?.pages?.[0]?.body).toBe('See _door_ now.\n');
  });

  it('normalizes a codex entry’s page before the entry cites it', () => {
    const commit = commitFor('A scene.\n', { codexRows: [{ id: 'row', name: 'Mara', type: 'character', page: { title: 'Mara', body: '[todo] Check.\n\nMara waits.\n' } }] });
    const body = commit.params.codex?.pages?.[0]?.body;
    expect(body).toBe('\\[todo] Check.\n\nMara waits.\n');
    expect(commit.params.codex?.entries?.[0]).toMatchObject({ page: 0, cite: { from: body?.indexOf('Mara'), quote: 'Mara' } });
  });

  it('finds a cite quote after Markdown spelling canonicalizes', () => {
    const commit = commitFor('A scene.\n', { codexRows: [{ id: 'row', name: '*light*', type: 'character', page: { title: 'Light', body: 'See *light* now.\n\n*light* waits.\n' } }] });
    const body = commit.params.codex?.pages?.[0]?.body;
    expect(body).toBe('See _light_ now.\n\n_light_ waits.\n');
    expect(commit.params.codex?.entries?.[0]).toMatchObject({ page: 0, cite: { from: body?.indexOf('_light_'), quote: '_light_' } });
  });

  it('finds a document cite after Markdown spelling canonicalizes', () => {
    const commit = commitFor('See *light* now.\n', { codexRows: [{ id: 'row', name: '*light*', type: 'character' }] });
    expect(commit.params.nodes[1]).toMatchObject({ body: 'See _light_ now.\n' });
    expect(commit.params.codex?.entries?.[0]).toMatchObject({ node: 1, cite: { from: 4, quote: '_light_' } });
    expect(commit.notices).toEqual([]);
  });
});
