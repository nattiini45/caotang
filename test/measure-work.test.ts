import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { measureWork } from './support/measure-work.js';

/** Compiles the pattern it is given inside the measured child, so the pattern travels as data rather than as source text. */
const MATCH = `export function match(pattern: string, text: string) { return new RegExp(pattern, 'iu').test(text); }`;

describe('the deterministic reader work counter', { timeout: 120_000 }, () => {
  it('counts nested loops, callback visits, and repeated native suffix searches', () => {
    const results = measureWork(`
      export function loops(n: number) {
        let total = 0;
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) total++;
        return total;
      }
      export function callbacks(n: number) {
        return Array.from({ length: n }, (_, i) => i).map(i => i + 1).length;
      }
      export function suffix(n: number) {
        const text = 'a'.repeat(n);
        for (let i = 0; i < n; i++) text.indexOf('b', i);
        return n;
      }
    `, [
      { name: 'loops', args: [10] }, { name: 'loops', args: [40] },
      { name: 'callbacks', args: [10] }, { name: 'callbacks', args: [40] },
      { name: 'suffix', args: [10] }, { name: 'suffix', args: [40] },
    ]);
    expect(results.map(({ result }) => result)).toEqual([100, 1600, 10, 40, 10, 40]);
    expect(results[1]!.steps / results[0]!.steps).toBeGreaterThan(14);
    expect(results[3]!.steps / results[2]!.steps).toBeGreaterThan(3);
    expect(results[5]!.scanned / results[4]!.scanned).toBeGreaterThan(14);
  });

  it.each(['^a+a+b', 'a+b', '^a+\\s*(?<=a)a+b'])('detects polynomial backtracking in %s', (pattern) => {
    const results = measureWork(MATCH, [{ name: 'match', args: [pattern, 'a'.repeat(32)] }, { name: 'match', args: [pattern, 'a'.repeat(128)] }]);
    expect(results.map(({ result }) => result)).toEqual([false, false]);
    expect(results[1]!.backtracks / results[0]!.backtracks).toBeGreaterThan(10);
  });

  it.each(['^a+a+b', 'a+a+b'])('refuses %s when it exhausts the linear work ceiling', (pattern) => {
    expect(() => measureWork(MATCH, [
      { name: 'match', args: [pattern, 'a'.repeat(1024)] },
    ])).toThrow('The regex work ceiling was exceeded');
  });

  it('detects restoring the XML duplicate-attribute scan', () => {
    const original = readFileSync(new URL('../packages/import-read/src/xml.ts', import.meta.url), 'utf8');
    const quadratic = original.replace('seen.has(attrName)', 'raw.some((a) => a.name === attrName)');
    expect(quadratic).not.toBe(original);
    const results = measureWork(quadratic, [128, 512].map((n) => ({
      name: 'readXml',
      args: [`<a ${Array.from({ length: n }, (_, i) => `x${i}="1"`).join(' ')} x0="2"/>`],
    })));
    expect(results[1]!.steps / results[0]!.steps).toBeGreaterThan(10);
    for (const { result } of results) expect(result).toMatchObject({ ok: false, error: { code: 'duplicate-attribute' } });
  });

  it('preserves global, sticky, split, replacement and no-match results', () => {
    const source = `export function run() {
      const g = /a/gu;
      const y = /a/yu;
      g.lastIndex = 9;
      y.lastIndex = 1;
      return ['ab'.split(/b/u), 'ab'.replace(/b/u, 'c'), /z/u.exec('ab'), g.exec('a'), y.exec('ba'), y.lastIndex];
    }`;
    expect(measureWork(source, [{ name: 'run', args: [] }])[0]!.result).toEqual([['a', ''], 'ac', null, null, ['a'], 2]);
  });

  it('normalizes lastIndex before accounting for global and sticky regex work', () => {
    const source = `export function run(index: number, sticky: boolean) {
      const re = new RegExp('^a+a+b', sticky ? 'yu' : 'gu');
      re.lastIndex = [NaN, -7, 0.5, 0, Infinity][index];
      const matched = re.test('a'.repeat(128));
      return { matched, lastIndex: re.lastIndex };
    }`;
    for (const sticky of [false, true]) {
      const results = measureWork(source, [0, 1, 2, 3, 4].map((index) => ({ name: 'run', args: [index, sticky] })));
      for (const { result } of results) expect(result).toEqual({ matched: false, lastIndex: 0 });
      expect(results[3]!.backtracks).toBeGreaterThan(0);
      for (const measured of results.slice(0, 3)) expect(measured.backtracks).toBe(results[3]!.backtracks);
      expect(results[4]!.backtracks).toBe(0);
    }
    expect(() => measureWork(`export function run() {
      const re = /^a+a+b/gu;
      re.lastIndex = NaN;
      return re.test('a'.repeat(1024));
    }`, [{ name: 'run', args: [] }])).toThrow('The regex work ceiling was exceeded');
  });
});
