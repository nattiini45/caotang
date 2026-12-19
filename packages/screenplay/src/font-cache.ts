/**
 * The PDF's fallback fonts are cached once per loader: `cjk-font.ts` and `emoji-font.ts` cache each of their two files
 * (full and common) once, and `rtl-font.ts` caches each shaped script's font once. A failed load is forgotten so a later
 * call can retry. All three modules are loaded lazily by `render-pdf.ts`, never at first load.
 */

import { loadFont, type FontLoader } from '@caotang/pdf-fonts';
import type { Font } from '@pdf-lib/fontkit';

/** A cache of parsed fonts, keyed by the loader that gives their bytes. */
export function fontCache(): (key: FontLoader, label: string) => Promise<Font> {
  const loaded = new WeakMap<FontLoader, Promise<Font>>();
  return (key, label) => {
    let font = loaded.get(key);
    if (font === undefined) {
      font = loadFont(key, label).catch((error: unknown) => {
        loaded.delete(key);
        throw error;
      });
      loaded.set(key, font);
    }
    return font;
  };
}
