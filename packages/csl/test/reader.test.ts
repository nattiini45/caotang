import { describe, expect, it } from 'vitest';
import { parseFixture, readItems, readStyle } from '../src/index.js';

describe('parseFixture', () => {
  it('refuses a malformed fixture loudly', () => {
    expect(() => parseFixture('>>===== MODE =====>>\nstyle\n')).toThrow('never closed');
    expect(() => parseFixture('>>===== MODE =====>>\nstyle\n<<===== CSL =====<<\n')).toThrow('closed as CSL');
    expect(() => parseFixture('stray\n')).toThrow('outside a section');
    expect(() => parseFixture('>>===== MODE =====>>\nstyle\n<<===== MODE =====<<\n')).toThrow('no RESULT');
  });
});

describe('readItems', () => {
  it('reads one item given as an object', () => {
    expect(readItems({ id: 'a', type: 'book' }).items.map((i) => i.id)).toEqual(['a']);
  });
});

describe('readStyle', () => {
  it('reads bytes as well as text', () => {
    const csl = '<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><citation><layout><text variable="title"/></layout></citation></style>';
    expect(readStyle(new TextEncoder().encode(csl)).ok).toBe(true);
  });

  it('reads a deep chain of macros without overflowing the stack', () => {
    const n = 20000;
    const macros = Array.from({ length: n }, (_, i) => `<macro name="m${i}">${i + 1 < n ? `<text macro="m${i + 1}"/>` : '<text variable="title"/>'}</macro>`).join('');
    const csl = `<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">${macros}<citation><layout><text macro="m0"/></layout></citation></style>`;
    expect(readStyle(csl).ok).toBe(true);
  });

  it('reports every refusal, not just the first', () => {
    const csl = '<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><citation><layout><text variable="colour"/><names variable="author"><institution/></names></layout></citation></style>';
    const read = readStyle(csl);
    expect(read.ok ? [] : read.refusals.map((r) => r.code)).toEqual(['unknown-variable', 'unsupported-element']);
  });
});
