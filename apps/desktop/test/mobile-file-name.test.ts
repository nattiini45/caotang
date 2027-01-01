/**
 * The name a generated file is staged under when the platform's picker would refuse the one the page made (mobile.md
 * §6.2). The page cannot import `mobile/src`, so the rule lives here and `mobile/src/file-out.ts` holds the picker's
 * own rules beside it; `mobile/test/file-out.test.ts` keeps the two answering alike.
 */

import { describe, expect, it } from 'vitest';

import { FILE_OUT_NAME_LIMIT, checkFileOut } from '../../../mobile/src/file-out.js';
import { fitFileOutName } from '../src/mobile/file-name.js';

describe('fitFileOutName', () => {
  it('leaves a name the picker already takes exactly as it is', () => {
    for (const name of ['notes.md', 'My Novel.caotang', 'Draft (timeline).png', 'a'.repeat(FILE_OUT_NAME_LIMIT)]) {
      expect(fitFileOutName(name), name).toBe(name);
      expect(checkFileOut(name, 'text/plain').ok, name).toBe(true);
    }
  });

  it('leaves a name with spaces around it exactly as it is, because the picker takes it', () => {
    for (const name of [' Draft.md', 'Note .md', 'a b.md', 'Draft (timeline) .png']) {
      expect(fitFileOutName(name), name).toBe(name);
      expect(checkFileOut(name, 'text/plain').ok, name).toBe(true);
    }
  });

  it('drops a leading dot, replaces what the picker refuses and names a nameless file', () => {
    expect(fitFileOutName('.Draft (timeline).png')).toBe('Draft (timeline).png');
    expect(fitFileOutName('a/b\\c.md')).toBe('a-b-c.md');
    expect(fitFileOutName('   ')).toBe('caotang');
    expect(fitFileOutName('...')).toBe('caotang');
    for (const name of ['.Draft (timeline).png', 'a/b\\c.md', '   ', '...']) {
      expect(checkFileOut(fitFileOutName(name), 'text/plain').ok, name).toBe(true);
    }
  });

  it('shortens an over-long name between whole code points and keeps its suffix and extension', () => {
    const fitted = fitFileOutName(`${'a'.repeat(300)} (timeline).png`);
    expect(fitted.length).toBeLessThanOrEqual(FILE_OUT_NAME_LIMIT);
    expect(fitted.endsWith(' (timeline).png')).toBe(true);
    expect(checkFileOut(fitted, 'image/png').ok).toBe(true);

    // A name of astral characters is cut between whole characters, never inside one.
    const astral = fitFileOutName(`${'\u{1F600}'.repeat(200)}.png`);
    expect(astral.length).toBeLessThanOrEqual(FILE_OUT_NAME_LIMIT);
    expect(astral.endsWith('.png')).toBe(true);
    expect(astral.isWellFormed()).toBe(true);
    expect(checkFileOut(astral, 'image/png').ok).toBe(true);
  });

  it('falls back to a plain name when the extension alone is longer than the picker takes', () => {
    const fitted = fitFileOutName(`draft.${'x'.repeat(FILE_OUT_NAME_LIMIT + 20)}`);
    expect(fitted).toBe('caotang');
    expect(checkFileOut(fitted, 'text/plain').ok).toBe(true);
  });

  it('answers as the picker\'s own rules do, for every name either of them is given', () => {
    // The two sides hold the same rule apart; a name the twin refuses must never come back from the fitter unchanged.
    const names = ['notes.md', 'My Novel.caotang', ' Draft.md', 'Note .md', '.Draft (timeline).png', 'a/b\\c.md', '   ', '...', `${'a'.repeat(300)} (timeline).png`, `${'\u{1F600}'.repeat(200)}.png`, `draft.${'x'.repeat(FILE_OUT_NAME_LIMIT + 20)}`, 'a'.repeat(FILE_OUT_NAME_LIMIT)];
    for (const name of names) {
      const fitted = fitFileOutName(name);
      expect(checkFileOut(fitted, 'text/plain').ok, name).toBe(true);
      expect(fitFileOutName(fitted), name).toBe(fitted);
    }
  });
});
