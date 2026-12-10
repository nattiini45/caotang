import { expect, test } from '@playwright/test';

import { bodyOf, declared, over, parseColour, ratio, readSource, schemeReader, svgColours, WALLPAPER_FILES, type Rgb } from './css-tokens.js';

/**
 * Modern's dialogs, menus and toasts (modern-interface.md §5.3, §7.6, §9.2, §9.3; M10, #311), read from surfaces-modern.css as written:
 *
 * - the light, system-dark and chosen-dark blocks define the same sheet primitives, the dark two with the same values, and none sets a
 *   material (`--mat-*`), so every fallback wins in both schemes;
 * - every transparency fallback (the system's, the Appearance switch, no backdrop-filter, more contrast) makes the sheets opaque;
 * - **contrast, computed** (§9.3; axe cannot see through backdrop-filter): Classic's text tokens as a dialog shows them (ink, soft ink,
 *   muted, danger, accent) on a dialog's sheet over its veil, and on a menu's or a toast's float glass without one, each composited over
 *   every colour the wallpaper draws, the paper and the solid surface (each taken as opaque, the worst case of any blend or blur), meet
 *   4.5:1, and the focus ring 3:1.
 */

const SURFACES = readSource('components/shell/modern/surfaces-modern.css');
const MODERN = readSource('tokens/modern.css');
const CLASSIC = readSource('tokens/classic.css');
const PREFIX = ":root[data-shell='modern']";
const LIGHT = `${PREFIX}:not([data-theme='dark']) {`;
const SYSTEM_DARK = `${PREFIX}:not([data-theme='light']) {`;
const CHOSEN_DARK = `${PREFIX}[data-theme='dark'] {`;

const own = {
  base: declared(bodyOf(SURFACES, `\n${PREFIX} {`)),
  light: declared(bodyOf(SURFACES, LIGHT)),
  systemDark: declared(bodyOf(SURFACES, SYSTEM_DARK)),
  chosenDark: declared(bodyOf(SURFACES, CHOSEN_DARK)),
};

const classicLight = declared(bodyOf(CLASSIC, '\n:root {'));
const classicDark = new Map([...classicLight, ...declared(bodyOf(CLASSIC, ":root[data-theme='dark'] {"))]);
const SCHEMES = {
  light: new Map([...classicLight, ...declared(bodyOf(MODERN, `\n${PREFIX} {`)), ...declared(bodyOf(MODERN, LIGHT)), ...own.base, ...own.light]),
  dark: new Map([...classicDark, ...declared(bodyOf(MODERN, `\n${PREFIX} {`)), ...declared(bodyOf(MODERN, CHOSEN_DARK)), ...own.base, ...own.chosenDark]),
} as const;
type Scheme = keyof typeof SCHEMES;
const { resolve, colour, opaque } = schemeReader(SCHEMES);

/** Everything that can be behind a dialog or a menu, each as opaque: every wallpaper colour, the paper and the solid surface. */
function behind(scheme: Scheme): Rgb[] {
  // Each scheme's wallpapers read together: the gate holds over all of their colours.
  const wall = svgColours(WALLPAPER_FILES[scheme].join('\n'));
  return [...wall, opaque(scheme, '--surface-page'), opaque(scheme, '--m-solid')];
}

/** What text in each surface sits on. A dialog's sheet blurs its veil (the ::backdrop) over the page; a menu or a toast has no veil. */
function surfaces(scheme: Scheme): Record<'dialog sheet' | 'menu and toast', Rgb[]> {
  const sheet = colour(scheme, '--m-sheet');
  const float = colour(scheme, '--m-float');
  const veil = colour(scheme, '--m-veil');
  return {
    'dialog sheet': behind(scheme).map((bg) => over(sheet, over(veil, bg))),
    'menu and toast': behind(scheme).map((bg) => over(float, bg)),
  };
}

test('the light and both dark blocks define the same sheet primitives, the dark two alike, and none sets a material', () => {
  expect([...own.systemDark.keys()].sort()).toEqual([...own.light.keys()].sort());
  expect([...own.systemDark].sort()).toEqual([...own.chosenDark].sort());
  for (const name of own.light.keys()) expect(name.startsWith('--mat-'), name).toBe(false);
  for (const name of own.base.keys()) expect(name.startsWith('--mat-'), name).toBe(true);
});

test('every transparency fallback makes the sheets opaque', () => {
  const fallbacks = {
    'prefers-reduced-transparency': bodyOf(SURFACES, '@media (prefers-reduced-transparency: reduce)'),
    'Reduce transparency switch': bodyOf(SURFACES, `${PREFIX}[data-transparency='reduced'] {`),
    'no backdrop-filter': bodyOf(SURFACES, '@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))'),
    'more contrast': bodyOf(SURFACES, '@media (prefers-contrast: more)'),
  };
  for (const [name, block] of Object.entries(fallbacks)) {
    const tokens = declared(block);
    if (name !== 'more contrast') expect(tokens.get('--mat-sheet-blur'), name).toBe('0px');
    for (const scheme of ['light', 'dark'] as const) {
      for (const material of ['--mat-sheet-bg', '--mat-float-bg']) {
        const value = (tokens.get(material) ?? '').replace(/var\((--[a-z0-9-]+)\)/g, (_all, inner: string) => resolve(scheme, inner));
        expect(parseColour(value).alpha, `${name}: ${scheme} ${material} is opaque`).toBe(1);
      }
    }
  }
});

for (const scheme of ['light', 'dark'] as const) {
  test(`contrast in dialogs, menus and toasts, ${scheme}: Classic's text tokens meet 4.5:1 over everything behind (§9.3)`, () => {
    for (const [surface, colours] of Object.entries(surfaces(scheme))) {
      for (const name of ['--ink', '--ink-soft', '--muted', '--danger', '--accent']) {
        const worst = Math.min(...colours.map((bg) => ratio(opaque(scheme, name), bg)));
        expect(worst, `${scheme}: ${name} on the ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      const worstRing = Math.min(...colours.map((bg) => Math.max(ratio(opaque(scheme, '--focus'), bg), ratio(opaque(scheme, '--focus-halo'), bg))));
      expect(worstRing, `${scheme}: focus ring on the ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });
}
