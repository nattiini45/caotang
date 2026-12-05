/**
 * The citation style ids, in the two places they are written down (csl.md §14): the bus's closed list, which a recipe's option is
 * validated against, and `@caotang/csl`'s table, which is what the engine actually loads. The bus cannot import the engine's table —
 * the engine is a lazy chunk and a bus import would pull it into the first load — so the two are kept equal here instead.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CITATION_STYLE_IDS } from '../packages/bus/src/citation-styles.js';
import { CITATION_STYLES, SHIPPED_LOCALE_FILES, citationStyleOf, isCitationStyleId } from '../packages/csl/src/index.js';

const ROOT = resolve(__dirname, '..');

describe('the shipped citation styles', () => {
  it('names the same ids in the bus and in the engine, in the same order', () => {
    expect(CITATION_STYLES.map((style) => style.id)).toEqual([...CITATION_STYLE_IDS]);
  });

  it('ships every file the table names, read from the package', () => {
    for (const style of CITATION_STYLES) {
      const text = readFileSync(resolve(ROOT, 'packages/csl/styles', style.file), 'utf8');
      // The class the table declares is the file's own, and a style that disagrees would write parentheses for a note style.
      expect(text, style.id).toContain(`class="${style.note ? 'note' : 'in-text'}"`);
      // The licence requires the authors' and contributors' listings to be kept, which means the file must still carry them.
      expect(text, style.id).toContain('<author>');
    }
  });

  it('ships the two locale files it names', () => {
    for (const path of Object.values(SHIPPED_LOCALE_FILES)) {
      const text = readFileSync(resolve(ROOT, 'packages/csl', path), 'utf8');
      expect(text).toContain('<locale');
    }
  });

  it('reads an id back to its style, and refuses one it does not ship', () => {
    expect(citationStyleOf('apa')?.note).toBe(false);
    expect(citationStyleOf('oscola')?.note).toBe(true);
    expect(citationStyleOf('harvard1')).toBeUndefined();
    expect(isCitationStyleId('din-1505-2')).toBe(true);
    expect(isCitationStyleId('')).toBe(false);
    expect(isCitationStyleId(3)).toBe(false);
  });

  it('names the CSL project where the styles came from (halls.md §8.1)', () => {
    const notices = readFileSync(resolve(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8');
    expect(notices).toContain('https://citationstyles.org/');
    expect(notices).toContain('citation-style-language/styles');
    expect(notices).toContain('citation-style-language/locales');
    expect(notices).toContain('CC-BY-SA-3.0');
    expect(notices).toContain('Attribution-ShareAlike 3.0 Unported');
  });
});
