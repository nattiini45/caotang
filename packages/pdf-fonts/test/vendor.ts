/** The vendored font packages (vendor/) as the tests read them: their files, sizes and the SHA-256 their SHA256SUMS pin. */

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { Font } from '@pdf-lib/fontkit';

import { hanGlyph, type HanLanguageTag } from '../src/han-locale.js';

const VENDOR = new URL('../../../vendor/', import.meta.url);

/** A file of vendor/, by its path under it (`noto-sans-cjk/SHA256SUMS`). */
export const vendorFile = (path: string): Buffer => readFileSync(new URL(path, VENDOR));

export const vendorSize = (path: string): number => statSync(new URL(path, VENDOR)).size;

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The SHA-256 a vendor package's SHA256SUMS pins for a file. */
export function pinnedSha256(directory: string, file: string): string | undefined {
  return vendorFile(`${directory}/SHA256SUMS`)
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => line.split(/\s+/))
    .find((parts) => parts[1] === file)?.[0];
}

/** Whether two values are the same as JSON: two outlines, two layouts. */
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** No language, and each regional form of the CJK font's `locl`. */
export const HAN_FORMS: readonly (HanLanguageTag | undefined)[] = [undefined, 'JAN ', 'KOR ', 'ZHT ', 'ZHH '];

/** How many (character, form) pairs two fonts draw differently, in advance or outline, over the forms each character is tried in. */
export function differingHanGlyphs(a: Font, b: Font, codes: Iterable<number>, formsOf: (code: number) => readonly (HanLanguageTag | undefined)[]): number {
  let differing = 0;
  for (const code of codes) {
    const ch = String.fromCodePoint(code);
    for (const tag of formsOf(code)) {
      const left = hanGlyph(a, ch, tag);
      const right = hanGlyph(b, ch, tag);
      if (left.advanceWidth !== right.advanceWidth || !same(left.path.toSVG(), right.path.toSVG())) differing += 1;
    }
  }
  return differing;
}
