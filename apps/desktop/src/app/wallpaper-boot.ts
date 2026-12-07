/**
 * The part of Modern's wallpaper choice that runs before the first paint (wallpaper.ts has the rest, loaded with Settings or a
 * picture): the kept choice goes on `<html>` as `data-wallpaper` and, for a shown picture, the material colours measured for it
 * (`css`, custom property declarations only). Kept this small on purpose, because it is in the first load.
 */

export const WALLPAPER_KEY = 'caotang.modern.wallpaper';
export const PICTURE_KEY = 'caotang.modern.wallpaper.picture';
const PICTURE_CSS = /^(?:--wp-(?:scrim|thick|frost)-(?:light|dark): rgba\([\d., ]+\);)+$/;

/** The kept choice as `<html>` needs it; anything unreadable is the harbour, and wallpaper.ts checks the id against its list. */
export function readBootWallpaper(store: Pick<Storage, 'getItem'> | null): { shown: string; css: string | null } {
  try {
    const picture = JSON.parse(store?.getItem(PICTURE_KEY) ?? 'null') as { shown?: unknown; css?: unknown } | null;
    if (picture?.shown === true && typeof picture.css === 'string' && PICTURE_CSS.test(picture.css)) return { shown: 'picture', css: picture.css };
    return { shown: store?.getItem(WALLPAPER_KEY) ?? 'harbour', css: null };
  } catch {
    return { shown: 'harbour', css: null };
  }
}

/** Puts the kept choice on `<html>` (interface.ts, with the interface); a shown picture's pixels load lazily. */
export function applyWallpaper(): void {
  let store: Storage | null = null;
  try {
    store = window.localStorage;
  } catch {
    // No store: the harbour.
  }
  const { shown, css } = readBootWallpaper(store);
  const root = document.documentElement;
  root.dataset['wallpaper'] = shown;
  if (css === null) return;
  root.style.cssText += css;
  void import('./wallpaper-picture.js').then((picture) => picture.loadPicture()).catch(() => undefined);
}
