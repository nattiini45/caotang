import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { GLASS_TOKENS, contrast, denser, glassFor, pictureGlass, type Rgb, type Scheme } from '../src/app/wallpaper-glass.js';
import { coloursOf, scaledSize } from '../src/app/wallpaper-picture.js';
import { PICTURE_KEY, WALLPAPERS, WALLPAPER_KEY, currentWallpaper, parsePicture, pictureProperties, readWallpaper, setWallpaper, shownWallpaper, wallpaperRevision } from '../src/app/wallpaper.js';
import { PICTURE_PROPERTIES, readBootWallpaper } from '../src/app/wallpaper-boot.js';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const MODERN = readFileSync(here('../src/tokens/modern.css'), 'utf8');
const FOLDER = here('../src/components/shell/modern/wallpapers/');

function block(selector: string): string {
  const start = MODERN.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  return MODERN.slice(start, MODERN.indexOf('}', start));
}

function token(body: string, name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(body);
  expect(match, name).not.toBeNull();
  return match![1]!.trim();
}

const hex = (rgb: Rgb): string => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
const rgba = (tint: { rgb: Rgb; alpha: number }): string => `rgba(${tint.rgb.join(', ')}, ${tint.alpha})`;

const BLOCKS: Record<Scheme, string> = {
  light: block(":root[data-shell='modern']:not([data-theme='dark'])"),
  dark: block(":root[data-shell='modern'][data-theme='dark']"),
};

describe('the glass a picture needs (modern-interface.md §9.3)', () => {
  it.each(['light', 'dark'] as const)('uses Modern’s own %s token values', (scheme) => {
    const tokens = GLASS_TOKENS[scheme];
    const body = BLOCKS[scheme];
    expect(token(body, '--on-glass')).toBe(hex(tokens.onGlass));
    expect(token(body, '--ink')).toBe(hex(tokens.ink));
    expect(token(body, '--focus')).toBe(hex(tokens.focus));
    expect(token(body, '--focus-halo')).toBe(hex(tokens.focusHalo));
    expect(token(body, '--m-glass')).toBe(rgba(tokens.glass));
    expect(token(body, '--m-scrim')).toBe(rgba(tokens.scrim));
    expect(token(body, '--m-thick')).toBe(rgba(tokens.thick));
    expect(token(body, '--m-frost')).toBe(rgba(tokens.frost));
  });

  it('keeps the scheme’s own glass for every built-in wallpaper, each over its own colours', () => {
    const files = readdirSync(FOLDER).filter((name) => name.endsWith('.svg')).sort();
    expect(files).toEqual(WALLPAPERS.flatMap((id) => [`${id}-dark.svg`, `${id}-light.svg`]).sort());
    for (const id of WALLPAPERS) {
      for (const scheme of ['light', 'dark'] as const) {
        const svg = readFileSync(`${FOLDER}${id}-${scheme}.svg`, 'utf8');
        const colours = [...new Set([...svg.matchAll(/#([0-9a-f]{6})\b/gi)].map((m) => m[1]!.toLowerCase()))].map(
          (h) => [0, 2, 4].map((at) => Number.parseInt(h.slice(at, at + 2), 16)) as unknown as Rgb,
        );
        expect(denser(glassFor(colours, scheme), scheme), `${id} ${scheme}`).toBe(false);
      }
    }
  });

  const pale: Rgb[] = [[255, 255, 255], [250, 246, 238], [240, 236, 255]];
  const dark: Rgb[] = [[0, 0, 0], [12, 14, 20], [30, 24, 40]];

  it('a pale picture keeps both schemes’ glass: the light ink and the dense dark glass already pass over white', () => {
    const glass = pictureGlass(pale);
    expect(denser(glass.light, 'light')).toBe(false);
    expect(denser(glass.dark, 'dark')).toBe(false);
    const tokens = GLASS_TOKENS.dark;
    const thick: Rgb = [0, 1, 2].map((at) => tokens.thick.rgb[at]! * tokens.thick.alpha + 255 * (1 - tokens.thick.alpha)) as unknown as Rgb;
    expect(contrast(tokens.onGlass, thick)).toBeGreaterThanOrEqual(4.5);
  });

  it('a dark picture keeps the dark glass and thickens the light glass until its text passes', () => {
    const glass = pictureGlass(dark);
    expect(denser(glass.dark, 'dark')).toBe(false);
    expect(denser(glass.light, 'light')).toBe(true);
    expect(glass.light.scrim).toBeGreaterThan(GLASS_TOKENS.light.scrim.alpha);
    expect(glass.light.thick).toBeGreaterThan(GLASS_TOKENS.light.thick.alpha);
  });

  it.each(['light', 'dark'] as const)('the thickened %s glass is the least that passes, and passes over any colour', (scheme) => {
    const tokens = GLASS_TOKENS[scheme];
    const extremes: Rgb[] = [[0, 0, 0], [255, 255, 255], [255, 0, 0], [0, 255, 0], [0, 0, 255]];
    const glass = glassFor(extremes, scheme);
    const over = (rgb: Rgb, alpha: number, below: Rgb): Rgb => [0, 1, 2].map((at) => rgb[at]! * alpha + below[at]! * (1 - alpha)) as unknown as Rgb;
    for (const w of extremes) {
      expect(contrast(tokens.onGlass, over(tokens.thick.rgb, glass.thick, w))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens.ink, over(tokens.frost.rgb, glass.frost, w))).toBeGreaterThanOrEqual(4.5);
    }
    const lighter = Math.round((glass.thick - 0.02) * 100) / 100;
    expect(extremes.some((w) => contrast(tokens.onGlass, over(tokens.thick.rgb, lighter, w)) < 4.5 || lighter < tokens.thick.alpha)).toBe(true);
  });
});

describe('the picture’s size and sample', () => {
  it('scales the longer edge down to 2,560 px and never enlarges', () => {
    expect(scaledSize(6000, 4000)).toEqual({ width: 2560, height: 1707 });
    expect(scaledSize(1000, 3000)).toEqual({ width: 853, height: 2560 });
    expect(scaledSize(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it('reads an RGBA sample as its colours', () => {
    expect(coloursOf([1, 2, 3, 255, 4, 5, 6, 0])).toEqual([[1, 2, 3], [4, 5, 6]]);
  });
});

describe('the kept choice (app/wallpaper.ts)', () => {
  const store = (values: Record<string, string>) => ({
    getItem: (key: string) => values[key] ?? null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  const glass = pictureGlass([[255, 255, 255]]);

  it('starts on the harbour, and ignores an unknown id or a damaged picture record', () => {
    expect(readWallpaper(store({}))).toEqual({ builtIn: 'harbour', picture: null });
    expect(readWallpaper(store({ [WALLPAPER_KEY]: 'volcano', [PICTURE_KEY]: '{"shown":true}' }))).toEqual({ builtIn: 'harbour', picture: null });
    expect(parsePicture('not json')).toBeNull();
  });

  it('shows a kept picture only while it is chosen; the built-in stays chosen beneath it', () => {
    const kept = readWallpaper(store({ [WALLPAPER_KEY]: 'tide', [PICTURE_KEY]: JSON.stringify({ shown: true, glass }) }));
    expect(kept.builtIn).toBe('tide');
    expect(shownWallpaper(kept)).toBe('picture');
    expect(shownWallpaper({ ...kept, picture: { glass, shown: false } })).toBe('tide');
  });

  it('puts each material’s measured colour for both schemes on the page', () => {
    const properties = pictureProperties(glass);
    expect(Object.keys(properties).sort()).toEqual(
      ['--wp-frost-dark', '--wp-frost-light', '--wp-scrim-dark', '--wp-scrim-light', '--wp-thick-dark', '--wp-thick-light'],
    );
    expect(properties['--wp-scrim-dark']).toBe(`rgba(14, 12, 24, ${glass.dark.scrim})`);
  });
});

describe('the first paint (app/wallpaper-boot.ts)', () => {
  const store = (values: Record<string, string>) => ({ getItem: (key: string) => values[key] ?? null });
  const properties = pictureProperties(pictureGlass([[0, 0, 0]]));

  it('shows the kept built-in, and a shown picture with its measured colours', () => {
    expect(readBootWallpaper(store({}))).toEqual({ shown: 'harbour', properties: null });
    expect(readBootWallpaper(store({ [WALLPAPER_KEY]: 'meadow' }))).toEqual({ shown: 'meadow', properties: null });
    expect(readBootWallpaper(store({ [WALLPAPER_KEY]: 'meadow', [PICTURE_KEY]: JSON.stringify({ shown: true, properties }) }))).toEqual({ shown: 'picture', properties });
  });

  it('falls back to the built-in for a hidden picture or one whose colours are not plain rgba values', () => {
    expect(readBootWallpaper(store({ [WALLPAPER_KEY]: 'lake', [PICTURE_KEY]: JSON.stringify({ shown: false, properties }) })).shown).toBe('lake');
    const bad = { ...properties, '--wp-scrim-light': 'url(https://example.invalid/x)' };
    expect(readBootWallpaper(store({ [PICTURE_KEY]: JSON.stringify({ shown: true, properties: bad }) })).shown).toBe('harbour');
    expect(PICTURE_PROPERTIES.sort()).toEqual(Object.keys(properties).sort());
  });
});

describe('a newer choice wins over a picture still importing', () => {
  it('counts every kept choice, so an import that started before one can tell', () => {
    vi.stubGlobal('document', { documentElement: { dataset: {} } });
    try {
      const before = wallpaperRevision();
      setWallpaper({ builtIn: 'lake', picture: null }, null);
      expect(wallpaperRevision()).toBe(before + 1);
      expect(currentWallpaper().builtIn).toBe('lake');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
