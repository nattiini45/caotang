/**
 * The part of Modern's wallpaper choice that runs before the first paint (wallpaper.ts has the rest, loaded with Settings or a
 * picture): it reads the kept choice from local storage and puts it on `<html>` as `data-wallpaper` and, for a shown picture, the
 * material colours measured for it. Kept this small on purpose, because it is in the first load.
 */

export const WALLPAPER_KEY = 'caotang.modern.wallpaper';
export const PICTURE_KEY = 'caotang.modern.wallpaper.picture';

/** The custom properties a shown picture sets: each material's colour, per scheme. */
export const PICTURE_PROPERTIES = ['scrim', 'thick', 'frost'].flatMap((material) => [`--wp-${material}-light`, `--wp-${material}-dark`]);

/** What `<html>` carries: the shown wallpaper's id, and a shown picture's material colours by property. */
export interface BootWallpaper {
  readonly shown: string;
  readonly properties: Readonly<Record<string, string>> | null;
}

/** The kept choice as `<html>` needs it; anything unreadable is the harbour, and wallpaper.ts checks the id against its list. */
export function readBootWallpaper(store: Pick<Storage, 'getItem'> | null): BootWallpaper {
  try {
    const picture = JSON.parse(store?.getItem(PICTURE_KEY) ?? 'null') as { shown?: unknown; properties?: Record<string, unknown> } | null;
    const properties = picture?.properties;
    if (picture?.shown === true && properties && PICTURE_PROPERTIES.every((name) => /^rgba\([\d., ]+\)$/.test(String(properties[name])))) {
      return { shown: 'picture', properties: properties as Record<string, string> };
    }
    return { shown: store?.getItem(WALLPAPER_KEY) ?? 'harbour', properties: null };
  } catch {
    return { shown: 'harbour', properties: null };
  }
}

export function applyBootWallpaper(wallpaper: BootWallpaper): void {
  const root = document.documentElement;
  root.dataset['wallpaper'] = wallpaper.shown;
  for (const name of PICTURE_PROPERTIES) {
    const value = wallpaper.properties?.[name];
    if (value === undefined) root.style?.removeProperty(name);
    else root.style?.setProperty(name, value);
  }
  if (wallpaper.properties !== null && typeof indexedDB !== 'undefined') {
    void import('./wallpaper-picture.js').then((picture) => picture.loadPicture()).catch(() => undefined);
  }
}

/** Puts the kept choice on `<html>` (interface.ts, with the interface). */
export function applyWallpaper(): void {
  let store: Storage | null = null;
  try {
    store = window.localStorage;
  } catch {
    // No store: the harbour.
  }
  applyBootWallpaper(readBootWallpaper(store));
}
