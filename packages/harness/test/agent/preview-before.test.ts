/**
 * The review view's `before` (issue #75): a scene.draft preview carries the text the draft
 * replaces or joins, a synopsis row its previous text, and a dialogue draft the container's
 * current Ink, so one diff view can compare every document a plan changes.
 */

import { describe, expect, it } from 'vitest';

import { previewFor } from '../../src/agent/ports.js';
import { makeState } from '../fixtures.js';

describe('scene.draft preview carries the before text', () => {
  it('is empty for a draft into a new scene', () => {
    const state = makeState();
    const preview = previewFor(state, 'scene.draft', { doc: 'The Friend', mode: 'draft' }, { text: 'New prose.', words: 2, revision: 0 }) as { before: string };
    expect(preview.before).toBe('');
  });

  it('is the join tail with the join point for a continue', () => {
    const state = makeState();
    const preview = previewFor(state, 'scene.draft', { doc: 'The Landing', mode: 'continue' }, { text: 'More.', words: 1, revision: 0 }) as {
      before: string;
      range: { from: number; to: number };
    };
    expect(preview.before.length).toBeGreaterThan(0);
    expect(preview.before.length).toBeLessThanOrEqual(600);
    expect(preview.range.from).toBe(preview.before.length);
    expect(preview.range.to).toBe(preview.before.length);
  });

  it('is the resolved range with context for a rewrite selection', () => {
    const state = makeState();
    const exact = 'ferry';
    const preview = previewFor(
      state,
      'scene.draft',
      { doc: 'The Landing', mode: 'rewrite_selection', selection: { exact, prefix: '', suffix: '', from: 4, to: 4 + exact.length, capturedRevision: 0 } },
      { text: 'She', words: 1, revision: 0 },
    ) as {
      before: string;
      range: { from: number; to: number };
      resolution: { rung: string };
    };
    expect(preview.before).toContain(exact);
    expect(preview.before.slice(preview.range.from, preview.range.to)).toBe(exact);
    expect(preview.resolution.rung).toBe('exact');
  });

  it('names the ask-back when the selection does not resolve', () => {
    const state = makeState();
    const preview = previewFor(
      state,
      'scene.draft',
      { doc: 'The Landing', mode: 'rewrite_selection', selection: { exact: 'text that never was in the scene at all', prefix: '', suffix: '', from: 0, to: 10, capturedRevision: 0 } },
      { text: 'replacement', words: 1, revision: 0 },
    ) as { resolution: { askBack: { reason: string } } };
    expect(typeof preview.resolution.askBack.reason).toBe('string');
  });
});

describe('synopsis.fill preview rows carry the previous text', () => {
  it('carries the stored synopsis for a replace and empty for a create', () => {
    const state = makeState();
    const landing = state.manifest.tree.find((node) => node.title === 'The Landing');
    const friend = state.manifest.tree.find((node) => node.title === 'The Friend');
    const preview = previewFor(
      state,
      'synopsis.fill',
      {},
      {
        kind: 'synopsis.fill',
        items: [
          { docId: landing?.id ?? '', synopsis: 'A new synopsis.' },
          { docId: friend?.id ?? '', synopsis: 'The first synopsis.' },
        ],
      },
    ) as { rows: { previous: string; action: string }[] };
    expect(preview.rows[0]?.previous).toBe('Elena returns to the island.');
    expect(preview.rows[0]?.action).toBe('replace');
    expect(preview.rows[1]?.previous).toBe('');
    expect(preview.rows[1]?.action).toBe('create');
  });
});
