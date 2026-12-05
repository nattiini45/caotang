import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { measureWork, type WorkResult } from '../../../test/support/measure-work.js';
import { dropUnresolvedPictures, relativeCandidates } from '../src/pictures.js';

const SOURCE = new URL('../src/pictures.ts', import.meta.url);
const SMALL = 1_000;
const LARGE = 10_000;

function expectLinear(small: WorkResult<unknown>, large: WorkResult<unknown>): void {
  for (const metric of ['steps', 'scanned', 'backtracks'] as const) {
    if (small[metric] === 0) expect(large[metric]).toBe(0);
    else expect(large[metric] / small[metric]).toBeLessThan(20);
  }
}

describe('hostile picture text is read in linear time', { timeout: 120_000 }, () => {
  it('a target of many query marks with a line break after them', () => {
    // The work counter does not see this shape (V8 fails `.*$` without counted backtracks), so the bound is time: the
    // unbounded cut took seconds at this length, the bounded one well under a millisecond.
    const target = `${'?'.repeat(100_000)}\nx`;
    const started = performance.now();
    expect(relativeCandidates('book/page.html', target)).toEqual(['book']);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('a paragraph of picture openers that never close', () => {
    const blocks = (n: number) => [{ kind: 'para' as const, md: '!['.repeat(n), text: '!['.repeat(n) }];
    const wrapper = `
      export function hostile(n) {
        const blocks = [{ kind: 'para', md: '!['.repeat(n), text: '!['.repeat(n) }];
        return dropUnresolvedPictures(blocks, new Set(), new Map([['import:html-image-0-1', 'a.png']])).blocks;
      }`;
    const measured = measureWork(readFileSync(SOURCE, 'utf8') + wrapper, [SMALL, LARGE].map((n) => ({ name: 'hostile', args: [n] })));
    expect(measured[1]!.result).toEqual(dropUnresolvedPictures(blocks(LARGE), new Set(), new Map([['import:html-image-0-1', 'a.png']])).blocks);
    expectLinear(measured[0]!, measured[1]!);
  });

  it('replaces exactly what the expression it replaced matched, on random picture text', () => {
    const before = /!\[((?:\\.|[^\]\\])*)\]\((import:[A-Za-z0-9._/-]+)\)/g;
    const alphabet = ['![', '!', '[', ']', '(', ')', '\\', '\n', 'a', '(import:r)', '](import:r)', '](import:s)'];
    const targets = new Map([['import:r', 'r.png'], ['import:s', 's.png']]);
    let seed = 7;
    const next = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    for (let round = 0; round < 2_000; round++) {
      const text = Array.from({ length: 1 + next(12) }, () => alphabet[next(alphabet.length)]).join('');
      const expected = text.replace(before, (_whole, alt: string) => alt);
      const [block] = dropUnresolvedPictures([{ kind: 'para', md: text, text }], new Set(), targets).blocks;
      expect(block, JSON.stringify(text)).toMatchObject({ md: expected });
    }
  });
});
