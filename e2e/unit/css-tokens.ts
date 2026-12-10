import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect } from '@playwright/test';

/**
 * Reading the app's stylesheets as written, for the specs that check its tokens (theme-contrast, token-parity, modern-tokens,
 * modern-surfaces): a rule's body, the custom properties a block declares, and the colour arithmetic of WCAG 2.2 contrast. Not a spec
 * file: it is imported.
 */

/** A file under apps/desktop/src, read as text. */
export function readSource(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../apps/desktop/src/${path}`, import.meta.url)), 'utf8');
}

/** The body of the first rule whose selector text is `marker`, from its opening brace to the matching close. */
export function bodyOf(css: string, marker: string): string {
  const start = css.indexOf(marker);
  if (start < 0) throw new Error(`no rule "${marker}"`);
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let at = open; at < css.length; at += 1) {
    if (css[at] === '{') depth += 1;
    if (css[at] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, at);
    }
  }
  throw new Error(`rule "${marker}" is not closed`);
}

/** The custom properties a block declares (its nested blocks too), by name, comments left out. */
export function declared(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of block.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) tokens.set(name, value.trim().replace(/\s+/g, ' '));
  }
  return tokens;
}

/**
 * Reads tokens in each scheme's merged declarations: a token's value with every var() replaced, the colour it names, and that colour
 * asserted opaque.
 */
export function schemeReader<Scheme extends string>(schemes: Record<Scheme, ReadonlyMap<string, string>>) {
  const resolve = (scheme: Scheme, name: string, seen: readonly string[] = []): string => {
    const value = schemes[scheme].get(name);
    if (value === undefined) throw new Error(`${scheme}: ${name} is not defined`);
    if (seen.includes(name)) throw new Error(`${scheme}: ${name} refers to itself`);
    return value.replace(/var\((--[a-z0-9-]+)\)/g, (_all, inner: string) => resolve(scheme, inner, [...seen, name]));
  };
  const colour = (scheme: Scheme, name: string): Rgba => parseColour(resolve(scheme, name));
  const opaque = (scheme: Scheme, name: string): Rgb => {
    const value = colour(scheme, name);
    expect(value.alpha, `${scheme} ${name} is opaque`).toBe(1);
    return value.rgb;
  };
  return { resolve, colour, opaque };
}

/** Every built-in wallpaper (app/wallpaper.ts), each scheme's SVGs as written. */
const BUILT_INS = ['harbour', 'mountains', 'dunes', 'lake', 'meadow', 'tide'] as const;
export const WALLPAPER_FILES = Object.fromEntries(
  (['light', 'dark'] as const).map((scheme) => [scheme, BUILT_INS.map((id) => readSource(`components/shell/modern/wallpapers/${id}-${scheme}.svg`))]),
) as Record<'light' | 'dark', string[]>;

// ---- Colour arithmetic (WCAG 2.2 relative luminance; compositing in sRGB, as browsers blend). ----

export type Rgb = readonly [number, number, number];
export interface Rgba {
  readonly rgb: Rgb;
  readonly alpha: number;
}

export function parseColour(text: string): Rgba {
  const value = text.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex !== null) {
    const digits = hex[1] ?? '';
    return { rgb: [0, 2, 4].map((at) => Number.parseInt(digits.slice(at, at + 2), 16)) as unknown as Rgb, alpha: 1 };
  }
  const rgba = /^rgba?\(([^)]*)\)$/i.exec(value);
  if (rgba !== null) {
    const parts = (rgba[1] ?? '').split(',').map((part) => Number.parseFloat(part));
    return { rgb: [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0], alpha: parts[3] ?? 1 };
  }
  throw new Error(`not a colour: ${text}`);
}

/** `top` composited over the opaque `below`. */
export function over(top: Rgba, below: Rgb): Rgb {
  return [0, 1, 2].map((at) => (top.rgb[at] ?? 0) * top.alpha + (below[at] ?? 0) * (1 - top.alpha)) as unknown as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as unknown as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio of two opaque colours, from 1 to 21. */
export function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Every colour an SVG draws: its gradient stops, fills and strokes. */
export function svgColours(svg: string): Rgb[] {
  const found = new Set([...svg.matchAll(/#[0-9a-f]{6}\b/gi)].map((match) => match[0].toLowerCase()));
  return [...found].map((hex) => parseColour(hex).rgb);
}
