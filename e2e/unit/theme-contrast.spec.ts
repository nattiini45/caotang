import { expect, test } from '@playwright/test';

import { bodyOf, parseColour, ratio, readSource } from './css-tokens.js';

/**
 * The muted text, and the warning colour the filter chips use, meet 4.5:1 on the token surfaces they sit on, in the light theme and in
 * both dark blocks (WCAG 2.2 1.4.3; ui-modules §0 item 5). The ratios come from the stylesheet's own tokens, so an edit that drops a
 * token below the bar fails here. The rendered page is scanned separately by axe-core (e2e/a11y-surfaces.spec.ts).
 */

/** The hex colour tokens a block declares, by name. */
function tokensOf(block: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) tokens[name] = value;
  }
  return tokens;
}

/** WCAG contrast ratio of two `#rrggbb` colours, from 1 to 21. */
const contrastOf = (a: string, b: string): number => ratio(parseColour(a).rgb, parseColour(b).rgb);

const css = readSource('styles.css');
/** Classic's token blocks (modern-interface.md §5.2): the :root blocks moved out of styles.css. */
const tokenCss = readSource('tokens/classic.css');
const THEMES: readonly { readonly name: string; readonly tokens: Record<string, string> }[] = [
  { name: 'light', tokens: tokensOf(bodyOf(tokenCss, '\n:root {')) },
  { name: 'dark (system)', tokens: tokensOf(bodyOf(tokenCss, ":root:not([data-theme='light']) {")) },
  { name: 'dark (chosen)', tokens: tokensOf(bodyOf(tokenCss, ":root[data-theme='dark'] {")) },
];
/**
 * The four token surfaces this file reads: the page (`--paper`), the rail and footer (`--panel`), the raised fields (`--raised`), and a
 * selected row (`--accent-soft`). This is a token check, not a page scan: the rendered rail and footer are scanned by axe in
 * e2e/a11y-surfaces.spec.ts, which also catches a colour a component sets on its own.
 */
const SURFACES = ['--paper', '--panel', '--raised', '--accent-soft'] as const;
const TEXT = ['--muted', '--warn'] as const;

test('every theme declares the surfaces and the text colours the check reads', () => {
  for (const theme of THEMES) {
    for (const name of [...SURFACES, ...TEXT]) {
      expect(theme.tokens[name.slice(2)], `${theme.name} declares ${name}`).toMatch(/^#[0-9a-f]{6}$/i);
    }
  }
});

test('muted text meets 4.5:1 on the four token surfaces (paper, panel, raised, accent-soft) in the light and both dark themes', () => {
  for (const theme of THEMES) {
    const muted = theme.tokens['muted'] ?? '';
    for (const surface of SURFACES) {
      const background = theme.tokens[surface.slice(2)] ?? '';
      expect(contrastOf(muted, background), `${theme.name}: ${muted} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('the warning colour that marks an unknown status meets 4.5:1 on the same four token surfaces', () => {
  for (const theme of THEMES) {
    const warn = theme.tokens['warn'] ?? '';
    for (const surface of SURFACES) {
      const background = theme.tokens[surface.slice(2)] ?? '';
      expect(contrastOf(warn, background), `${theme.name}: ${warn} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

/**
 * Apply-then-review (editor-engine §15): the words an agent edit added and removed are drawn on a tint, and the text on that tint meets
 * 4.5:1 in the light theme and both dark blocks. The tint is never the only cue: the insertion rule underlines and the deletion rule
 * strikes through.
 */
test('review marks: the ink on the insertion and deletion tints meets 4.5:1 in every theme, and each mark has a cue besides colour', () => {
  for (const theme of THEMES) {
    for (const kind of ['add', 'del'] as const) {
      const ink = theme.tokens[`suggest-${kind}-ink`] ?? '';
      const background = theme.tokens[`suggest-${kind}-bg`] ?? '';
      expect(background, `${theme.name} declares the ${kind} tint`).toMatch(/^#[0-9a-f]{6}$/i);
      expect(contrastOf(ink, background), `${theme.name}: ${ink} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  }
  expect(bodyOf(css, '.suggestion-insertion {')).toMatch(/text-decoration:\s*underline/);
  expect(bodyOf(css, '.suggestion-deletion {')).toMatch(/text-decoration:\s*line-through/);
});
