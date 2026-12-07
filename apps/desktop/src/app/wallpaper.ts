/**
 * Modern's wallpaper choice (modern-interface.md §5.3): one of the built-in pairs, or a picture of the writer's own. Both are kept
 * in this browser only, never in a project, a bundle or an export.
 *
 * The choice lives in local storage, read as Modern's chunk loads, before Modern paints (wallpaper-boot.ts; nothing of it is in Classic's first load):
 * `caotang.modern.wallpaper` holds the built-in's id (no key is the harbour), and `caotang.modern.wallpaper.picture` holds, while a
 * picture is kept, whether it is shown, the glass it needs in each scheme (wallpaper-glass.ts) and the material colours that
 * glass gives, so the first paint needs no arithmetic. The picture's pixels are in the
 * app database and load lazily (wallpaper-picture.ts). On `<html>` the choice is `data-wallpaper` and, for a picture, the material
 * colours as custom properties that wallpapers.css reads; each built-in's asset is named only by its own rule, so only the chosen
 * one loads. Every storage access is guarded: a failed store only loses the memory.
 */

import { PICTURE_KEY, WALLPAPER_KEY } from './wallpaper-boot.js';
import { tint, type GlassAlphas, type PictureGlass, type Scheme } from './wallpaper-glass.js';

export { PICTURE_KEY, WALLPAPER_KEY } from './wallpaper-boot.js';

export const WALLPAPERS = ['harbour', 'mountains', 'dunes', 'lake', 'meadow', 'tide'] as const;
export type BuiltInWallpaper = (typeof WALLPAPERS)[number];
export const DEFAULT_WALLPAPER: BuiltInWallpaper = 'harbour';


export interface KeptPicture {
  readonly shown: boolean;
  readonly glass: PictureGlass;
}

export interface WallpaperChoice {
  readonly builtIn: BuiltInWallpaper;
  readonly picture: KeptPicture | null;
}

export type WallpaperStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function local(): WallpaperStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isBuiltIn(value: unknown): value is BuiltInWallpaper {
  return typeof value === 'string' && (WALLPAPERS as readonly string[]).includes(value);
}

function isAlpha(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

function isAlphas(value: unknown): value is GlassAlphas {
  const v = value as Partial<GlassAlphas> | null;
  return typeof v === 'object' && v !== null && isAlpha(v.scrim) && isAlpha(v.thick) && isAlpha(v.frost);
}

/** A kept picture record, or `null` for anything else (an older or damaged value is dropped, not trusted). */
export function parsePicture(raw: string | null): KeptPicture | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<KeptPicture> | null;
    if (typeof value?.shown !== 'boolean' || !isAlphas(value.glass?.light) || !isAlphas(value.glass?.dark)) return null;
    return { shown: value.shown, glass: { light: value.glass.light, dark: value.glass.dark } };
  } catch {
    return null;
  }
}

// What this visit chose and the store could not keep.
let unkept: WallpaperChoice | null = null;

export function readWallpaper(store: WallpaperStore | null = local()): WallpaperChoice {
  if (unkept !== null) return unkept;
  try {
    const builtIn = store?.getItem(WALLPAPER_KEY) ?? null;
    return { builtIn: isBuiltIn(builtIn) ? builtIn : DEFAULT_WALLPAPER, picture: parsePicture(store?.getItem(PICTURE_KEY) ?? null) };
  } catch {
    return { builtIn: DEFAULT_WALLPAPER, picture: null };
  }
}

/** What the stage shows: a built-in's id, or `'picture'`. */
export function shownWallpaper(choice: WallpaperChoice): BuiltInWallpaper | 'picture' {
  return choice.picture?.shown === true ? 'picture' : choice.builtIn;
}

const MATERIALS = ['scrim', 'thick', 'frost'] as const;
const SCHEMES: readonly Scheme[] = ['light', 'dark'];

/** The custom properties a shown picture puts on `<html>`: each material's colour, per scheme. */
export function pictureProperties(glass: PictureGlass): Record<string, string> {
  const properties: Record<string, string> = {};
  for (const scheme of SCHEMES) for (const material of MATERIALS) properties[`--wp-${material}-${scheme}`] = tint(scheme, material, glass[scheme][material]);
  return properties;
}

const listeners = new Set<() => void>();
let current: WallpaperChoice | null = null;
let revision = 0;

/** Grows with every choice kept this visit, so a picture that finishes importing after a newer choice can tell (wallpaper-picture.ts). */
export function wallpaperRevision(): number {
  return revision;
}

/** The declarations a shown picture's colours make, as wallpaper-boot.ts applies them before Modern paints. */
export function pictureCss(glass: PictureGlass): string {
  return Object.entries(pictureProperties(glass)).map(([name, value]) => `${name}: ${value};`).join('');
}

/** Puts the choice on `<html>` and tells Settings; a shown picture's pixels load lazily (wallpaper-picture.ts). */
export function applyWallpaper(choice: WallpaperChoice = readWallpaper()): void {
  current = choice;
  const root = document.documentElement;
  const shown = shownWallpaper(choice);
  root.dataset['wallpaper'] = shown;
  const properties = shown === 'picture' && choice.picture !== null ? pictureProperties(choice.picture.glass) : {};
  for (const scheme of SCHEMES) {
    for (const material of MATERIALS) {
      const name = `--wp-${material}-${scheme}`;
      const value = properties[name];
      if (value === undefined) root.style?.removeProperty(name);
      else root.style?.setProperty(name, value);
    }
  }
  if (shown === 'picture' && typeof indexedDB !== 'undefined') {
    void import('./wallpaper-picture.js').then((picture) => picture.loadPicture()).catch(() => undefined);
  }
  for (const listener of listeners) listener();
}

/** The choice in force, for `useSyncExternalStore`. */
export function currentWallpaper(): WallpaperChoice {
  return (current ??= readWallpaper());
}

export function subscribeWallpaper(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Keeps and applies a new choice. Returns whether this browser kept it (otherwise it holds for this visit). */
export function setWallpaper(choice: WallpaperChoice, store: WallpaperStore | null = local()): boolean {
  let kept = store !== null;
  try {
    if (choice.builtIn === DEFAULT_WALLPAPER) store?.removeItem(WALLPAPER_KEY);
    else store?.setItem(WALLPAPER_KEY, choice.builtIn);
    if (choice.picture === null) store?.removeItem(PICTURE_KEY);
    else store?.setItem(PICTURE_KEY, JSON.stringify({ ...choice.picture, css: pictureCss(choice.picture.glass) }));
  } catch {
    kept = false;
  }
  unkept = kept ? null : choice;
  revision += 1;
  applyWallpaper(choice);
  return kept;
}
