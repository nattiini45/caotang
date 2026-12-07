/**
 * The glass a picture of the writer's own needs (modern-interface.md §5.3, §9.3): the same computed contrast gate the built-in
 * wallpapers pass in CI, run in the browser over the colours a picture shows. Each colour is taken as opaque, the worst case of any
 * blend or blur of them. Where the scheme's own scrim, thick glass or frost would leave text under its floor, the material is made
 * denser, in steps, until every pair passes; at full opacity each material is a solid tint, which passes over anything.
 *
 * Pure: no DOM. The token values below are Modern's (tokens/modern.css); apps/desktop/test/wallpaper-glass.test.ts holds them equal.
 */

export type Rgb = readonly [number, number, number];
export type Scheme = 'light' | 'dark';

interface Tint {
  readonly rgb: Rgb;
  readonly alpha: number;
}

export interface SchemeTokens {
  readonly onGlass: Rgb;
  readonly ink: Rgb;
  readonly focus: Rgb;
  readonly focusHalo: Rgb;
  readonly glass: Tint;
  readonly scrim: Tint;
  readonly thick: Tint;
  readonly frost: Tint;
}

export const GLASS_TOKENS: Readonly<Record<Scheme, SchemeTokens>> = {
  light: {
    onGlass: [0x1b, 0x1a, 0x1f],
    ink: [0x24, 0x21, 0x1f],
    focus: [0x37, 0x30, 0xa3],
    focusHalo: [0xff, 0xff, 0xff],
    glass: { rgb: [255, 255, 255], alpha: 0.14 },
    scrim: { rgb: [255, 252, 250], alpha: 0.3 },
    thick: { rgb: [255, 250, 248], alpha: 0.4 },
    frost: { rgb: [255, 253, 249], alpha: 0.62 },
  },
  dark: {
    onGlass: [0xf5, 0xf4, 0xf8],
    ink: [0xec, 0xe8, 0xe2],
    focus: [0xbc, 0xb7, 0xff],
    focusHalo: [0x12, 0x10, 0x2a],
    glass: { rgb: [30, 28, 44], alpha: 0.18 },
    scrim: { rgb: [14, 12, 24], alpha: 0.56 },
    thick: { rgb: [22, 20, 34], alpha: 0.64 },
    frost: { rgb: [28, 27, 33], alpha: 0.68 },
  },
};

/** The opacity of each material a picture needs in one scheme. */
export interface GlassAlphas {
  readonly scrim: number;
  readonly thick: number;
  readonly frost: number;
}

/** What a picture needs in both schemes, kept with it in this browser. */
export type PictureGlass = Readonly<Record<Scheme, GlassAlphas>>;

const TEXT = 4.5;
const NON_TEXT = 3;
const STEP = 0.02;

function over(top: Tint, below: Rgb): Rgb {
  return [0, 1, 2].map((at) => top.rgb[at]! * top.alpha + below[at]! * (1 - top.alpha)) as unknown as Rgb;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as unknown as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function passes(backgrounds: readonly Rgb[], text: Rgb, tokens: SchemeTokens): boolean {
  return backgrounds.every(
    (bg) => contrast(text, bg) >= TEXT && Math.max(contrast(tokens.focus, bg), contrast(tokens.focusHalo, bg)) >= NON_TEXT,
  );
}

function densest(start: number, fits: (alpha: number) => boolean): number {
  for (let alpha = start; alpha < 1; alpha = Math.round((alpha + STEP) * 100) / 100) if (fits(alpha)) return alpha;
  return 1;
}

/** The least dense scrim, thick glass and frost, from the scheme's own values up, that keep every pair of §9.3 over `colours`. */
export function glassFor(colours: readonly Rgb[], scheme: Scheme): GlassAlphas {
  const tokens = GLASS_TOKENS[scheme];
  const scrim = densest(tokens.scrim.alpha, (alpha) =>
    passes(colours.map((w) => over({ ...tokens.scrim, alpha }, over(tokens.glass, w))), tokens.onGlass, tokens),
  );
  const thick = densest(tokens.thick.alpha, (alpha) => passes(colours.map((w) => over({ ...tokens.thick, alpha }, w)), tokens.onGlass, tokens));
  const frost = densest(tokens.frost.alpha, (alpha) => passes(colours.map((w) => over({ ...tokens.frost, alpha }, w)), tokens.ink, tokens));
  return { scrim, thick, frost };
}

export function pictureGlass(colours: readonly Rgb[]): PictureGlass {
  return { light: glassFor(colours, 'light'), dark: glassFor(colours, 'dark') };
}

/** Whether a picture needs denser glass than the scheme's own in any material. */
export function denser(glass: GlassAlphas, scheme: Scheme): boolean {
  const tokens = GLASS_TOKENS[scheme];
  return glass.scrim > tokens.scrim.alpha || glass.thick > tokens.thick.alpha || glass.frost > tokens.frost.alpha;
}

/** The CSS colour of a material at the opacity a picture needs. */
export function tint(scheme: Scheme, material: keyof GlassAlphas, alpha: number): string {
  return 'rgba(' + [...GLASS_TOKENS[scheme][material].rgb, alpha].join(', ') + ')';
}
