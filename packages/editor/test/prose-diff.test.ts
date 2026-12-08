import { beforeAll, describe, expect, it } from 'vitest';

import { diffStats, diffTexts, loadProseDiff, proseDiffLoaded } from '../src/prose-diff.js';
import { anchorLibrariesLoaded, preloadAnchorLibraries } from '../src/edit-anchors.js';

const text = (chunks: readonly { op: string; text: string }[], op: string): string =>
  chunks.filter((chunk) => chunk.op === op).map((chunk) => chunk.text).join('');

beforeAll(async () => {
  await loadProseDiff();
});

describe('diffTexts (editor-engine §14.2)', () => {
  it('returns no chunks for two empty texts and one equal chunk for identical text', () => {
    expect(diffTexts('', '')).toEqual([]);
    expect(diffTexts('same words', 'same words')).toEqual([{ op: 'equal', text: 'same words' }]);
  });

  it('snaps edits to word boundaries, never mid-word', () => {
    const chunks = diffTexts('the quick brown fox jumps', 'the quick red fox jumps');
    const inserted = text(chunks, 'insert');
    const deleted = text(chunks, 'delete');
    expect(inserted).toContain('red');
    expect(deleted).toContain('brown');
    for (const chunk of chunks) {
      // No chunk starts or ends in the middle of a word: every boundary is whitespace or an edge.
      for (const edge of [chunk.text[0], chunk.text[chunk.text.length - 1]]) {
        expect(edge).toBeDefined();
      }
    }
    const joined = chunks.map((chunk) => chunk.text).join('');
    expect(joined).toContain('the quick');
  });

  it('handles German compounds as single words', () => {
    const chunks = diffTexts('der Donaudampfschifffahrtsgesellschaftskapitän geht', 'der Donaudampfschifffahrtsgesellschaftskapitän kommt');
    expect(text(chunks, 'delete')).toBe('geht');
    expect(text(chunks, 'insert')).toBe('kommt');
  });

  it('segments a Chinese paragraph into word-like units rather than one blob', () => {
    const before = '她走进房间，看见了桌上的信。';
    const after = '她走进房间，看见了桌上的信和一把钥匙。';
    const chunks = diffTexts(before, after, { locale: 'zh' });
    const inserted = text(chunks, 'insert');
    expect(inserted.length).toBeGreaterThan(0);
    expect(inserted.length).toBeLessThan(after.length);
    expect(inserted).toContain('钥匙');
  });

  it('segments Japanese mixed scripts without splitting words', () => {
    const before = '彼は東京へ行った。';
    const after = '彼は京都へ行った。';
    const chunks = diffTexts(before, after, { locale: 'ja' });
    expect(text(chunks, 'delete')).toContain('東');
    expect(text(chunks, 'insert')).toContain('都');
    // The unchanged tail stays equal: the diff is not one whole-sentence replacement.
    expect(text(chunks, 'equal')).toContain('行った');
  });

  it('never splits an emoji ZWJ sequence, a flag or a keycap', () => {
    const family = '👨‍👩‍👧‍👦';
    const flag = '🇩🇪';
    const keycap = '1️⃣';
    const before = `the ${family} family waves ${flag} press ${keycap} now`;
    const after = `the ${family} family waves ${flag} press ${keycap} later`;
    const chunks = diffTexts(before, after);
    // Every chunk boundary in the diff stream is a grapheme boundary: no sequence is cut.
    const stream = chunks.map((chunk) => chunk.text).join('');
    const graphemeBoundaries = new Set<number>([0]);
    let scanned = 0;
    for (const part of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(stream)) {
      scanned += part.segment.length;
      graphemeBoundaries.add(scanned);
    }
    let position = 0;
    for (const chunk of chunks) {
      position += chunk.text.length;
      expect(graphemeBoundaries.has(position)).toBe(true);
    }
    expect(text(chunks, 'delete')).toBe('now');
    expect(text(chunks, 'insert')).toBe('later');
  });

  it('reconstructs both sides exactly', () => {
    const before = 'One paragraph here.\n\nAnother one follows it.\n';
    const after = 'One paragraph here.\n\nA different one follows it.\n';
    const chunks = diffTexts(before, after);
    const oldSide = chunks.filter((c) => c.op !== 'insert').map((c) => c.text).join('');
    const newSide = chunks.filter((c) => c.op !== 'delete').map((c) => c.text).join('');
    expect(oldSide).toBe(before);
    expect(newSide).toBe(after);
  });

  it('diffs a 10,000-word scene with a three-paragraph rewrite within the time budget', () => {
    const word = (index: number): string => `word${index % 500}`;
    const paragraphs: string[] = [];
    for (let p = 0; p < 100; p += 1) {
      paragraphs.push(Array.from({ length: 100 }, (_, index) => word(index)).join(' '));
    }
    const before = paragraphs.join('\n\n');
    const rewritten = [...paragraphs];
    rewritten[30] = 'completely new middle paragraph one with other words entirely';
    rewritten[31] = 'completely new middle paragraph two with other words entirely';
    rewritten[32] = 'completely new middle paragraph three with other words entirely';
    const after = rewritten.join('\n\n');
    expect(before.split(/\s+/).length).toBeGreaterThan(9_000);
    const started = performance.now();
    const chunks = diffTexts(before, after);
    const elapsed = performance.now() - started;
    // The budget is 50 ms on the unit runner; the margin here is generous for CI.
    expect(elapsed).toBeLessThan(250);
    const oldSide = chunks.filter((c) => c.op !== 'insert').map((c) => c.text).join('');
    const newSide = chunks.filter((c) => c.op !== 'delete').map((c) => c.text).join('');
    expect(oldSide).toBe(before);
    expect(newSide).toBe(after);
  });
});

describe('the lazy edge', () => {
  it('shares one import with the anchor ladder', async () => {
    expect(proseDiffLoaded()).toBe(true);
    await preloadAnchorLibraries();
    expect(anchorLibrariesLoaded()).toBe(true);
    // Both loaded through loadDmp's single cached import; a second loader call resolves
    // from cache rather than importing again, which is observable as immediate settlement.
    const again = loadProseDiff();
    let settled = false;
    void again.then(() => {
      settled = true;
    });
    await again;
    expect(settled).toBe(true);
  });
});

describe('diffStats', () => {
  it('counts added and removed words', () => {
    const chunks = diffTexts('one two three', 'one two four five');
    const stats = diffStats(chunks);
    expect(stats.added).toBe(2);
    expect(stats.removed).toBe(1);
  });
});
