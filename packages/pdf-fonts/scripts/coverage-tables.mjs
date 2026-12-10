/* global URL */
// The root lint config gives Node globals to tools/ and to TypeScript only. These scripts run under Node, so they name the
// globals they read here rather than widening the config for one folder.
/**
 * What the coverage scripts share: a font's code points as the "gap.length" ranges the tables hold, and a long table as the
 * string literals a generated file writes it in.
 */
import { readFileSync } from 'node:fs';
import fontkit from '@pdf-lib/fontkit';

/**
 * The code points a font file maps (its cmap), as "gap.length" ranges in base 36: the gap from the end of the range before
 * it, and its own length. `file` is relative to this folder.
 */
export function fontRanges(file) {
  const font = fontkit.create(readFileSync(new URL(file, import.meta.url)));
  const points = [...font.characterSet].sort((a, b) => a - b);
  const tokens = [];
  let previousEnd = -1;
  for (let i = 0; i < points.length; ) {
    let j = i;
    while (j + 1 < points.length && points[j + 1] === points[j] + 1) j++;
    tokens.push(`${(points[i] - previousEnd - 1).toString(36)}.${(j - i + 1).toString(36)}`);
    previousEnd = points[j];
    i = j + 1;
  }
  return { font, tokens, count: points.length };
}

/** A long space-separated table as string literals of about 116 characters, joined with `+`. */
export function literal(body) {
  const lines = body.match(/.{1,116}(?: |$)/g).map((line) => `  '${line.trimEnd()} ' +`);
  lines[lines.length - 1] = lines[lines.length - 1].replace(/ ' \+$/, "';");
  return lines.join('\n');
}
