import { describe, expect, it } from 'vitest';
import { parseComicScript } from '../src/script.js';

const N = 50_000;
const run = ' '.repeat(N);

/** Each line aims at one expression of the script reader; every one used to cost time quadratic in its length, or could. */
const HOSTILE: readonly (readonly [string, string])[] = [
  ['a header form with a long emphasis run before its last word', `PAGE 1\na${'*'.repeat(N)}b`],
  ['a panel heading whose tail is spaces and a carriage return', `PAGE 1\nPanel 1:${run}\r.`],
  ['a numbered panel heading whose tail is spaces and a carriage return', `PAGE 1\n1)${run}\r.`],
  ['a lettering line whose text is spaces and a carriage return', `PAGE 1\nPanel 1\nMARA:${run}\r.`],
  ['a lettering line with many modifier groups', `PAGE 1\nPanel 1\nMARA ${'(a) '.repeat(N / 4)}: Hi.`],
  ['a lettering modifier with many openers', `PAGE 1\nPanel 1\nMARA (${'('.repeat(N)}): Hi.`],
];

describe('hostile comic script lines are read in linear time', () => {
  it.each(HOSTILE)('%s', (_, body) => {
    const started = performance.now();
    parseComicScript(body);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
