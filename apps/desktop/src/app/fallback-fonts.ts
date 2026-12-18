/// <reference types="vite/client" />
// The `?url` imports below are typed by Vite's client types; the root typecheck (e2e/) reaches this file through the session.
/**
 * The PDFs' fallback fonts, read in the browser (the contact sheet and the screenplay PDF load the same five, and the colour emoji file): Noto Sans Mono
 * CJK SC for text outside Latin script, Noto Emoji (monochrome) for emoji, and Noto Sans Arabic, Noto Sans Hebrew and the ten Noto Sans Indic fonts
 * for those scripts. The colour emoji (`@caotang/font-noto-color-emoji`, Noto Color Emoji as vector pictures, 5 MB) is one more file
 * the same way, fetched only for an export with Colour emoji on and an emoji the file has; it is checked by length and SHA-256 when it is opened
 * (`@caotang/pdf-fonts/colour`), so it is not a font file and is not given the font signature check.
 *
 * The font files come from `@caotang/font-noto-cjk`, `@caotang/font-noto-emoji`, `@caotang/font-noto-arabic`,
 * `@caotang/font-noto-hebrew` and the `@caotang/font-noto-*` script packages. The `?url` imports make Vite emit each
 * as an asset of its own, served from this app's origin like every other file, so the Content-Security-Policy needs no
 * change and no CDN is involved. Each import is dynamic and sits inside its loader, so neither the URL module nor the file is
 * fetched until a contact sheet holds text that needs it (CJK text, an emoji, or Arabic, Hebrew or an Indic script) and the exporter asks for it.
 *
 * The CJK and the emoji font each have a second, smaller file beside the full one, cut to the characters of everyday use
 * (`NotoSansMonoCJKsc-Regular-common.woff`, 2.0 MB of the full 10.7 MB, and `NotoEmoji-Regular-common.woff`, 0.3 of 0.6 MB). The
 * loader is the full font's and carries the common file's as `common` ({@link withCommon}); a PDF that sets only common characters
 * in the font fetches that one, and any other character fetches the full font (`@caotang/pdf-fonts/common`).
 *
 * The CJK font's Bold (`NotoSansMonoCJKsc-Bold.woff`, 10.8 MB, and its common file, 2.0 MB) is fetched the same way, and only when the
 * contact sheet's title, page label or a number chip holds text outside Latin script; without it that text is the Regular with a stroke.
 */

import { checkFontBytes, withCommon, type ComicLetteringFace, type CommonFontLoader, type ComicLetteringFontLoader, type FontLoader } from '@caotang/pdf-fonts';
import type { IndicFontLoaders } from '@caotang/exporter';

/** A `?url` import: Vite emits the file as an asset and the module's default export is its URL. */
type UrlModule = () => Promise<{ readonly default: string }>;

/** The bytes at a URL, refused when the server did not answer with the file. */
async function fetchAsset(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * The loader of the font file a `?url` import names. A body that does not start as a font file does (an HTML page from a dev server's
 * fallback, a service worker or a proxy, answered with 200) is refused here with what was served, rather than reaching fontkit as a parse error.
 */
function fontAt(url: UrlModule): FontLoader {
  return async () => {
    const { default: href } = await url();
    return checkFontBytes(await fetchAsset(href), href);
  };
}

export const loadCjkFontOverHttp: CommonFontLoader = withCommon(
  fontAt(() => import('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Regular.woff?url')),
  fontAt(() => import('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Regular-common.woff?url')),
);

export const loadCjkBoldFontOverHttp: CommonFontLoader = withCommon(
  fontAt(() => import('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Bold.woff?url')),
  fontAt(() => import('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Bold-common.woff?url')),
);

export const loadEmojiFontOverHttp: CommonFontLoader = withCommon(
  fontAt(() => import('@caotang/font-noto-emoji/NotoEmoji-Regular.woff?url')),
  fontAt(() => import('@caotang/font-noto-emoji/NotoEmoji-Regular-common.woff?url')),
);

/** The colour emoji file, whole. `ColourEmoji.open` checks its length and SHA-256, so a page served in its place is refused there. */
export const loadColourEmojiOverHttp: FontLoader = async () => {
  const { default: url } = await import('@caotang/font-noto-color-emoji/NotoColorEmoji.bin?url');
  return fetchAsset(url);
};

export const loadArabicFontOverHttp: FontLoader = fontAt(() => import('@caotang/font-noto-arabic/NotoSansArabic-Regular.ttf?url'));

export const loadHebrewFontOverHttp: FontLoader = fontAt(() => import('@caotang/font-noto-hebrew/NotoSansHebrew-Regular.ttf?url'));

/**
 * The Indic fonts, one file each from its `@caotang/font-noto-*` package. Each import is dynamic and sits inside its loader,
 * so a PDF fetches only the scripts its text holds, and nothing is fetched before a file is exported.
 */
export const loadIndicFontsOverHttp: IndicFontLoaders = {
  devanagari: fontAt(() => import('@caotang/font-noto-devanagari/NotoSansDevanagari-Regular.ttf?url')),
  bengali: fontAt(() => import('@caotang/font-noto-bengali/NotoSansBengali-Regular.ttf?url')),
  gurmukhi: fontAt(() => import('@caotang/font-noto-gurmukhi/NotoSansGurmukhi-Regular.ttf?url')),
  gujarati: fontAt(() => import('@caotang/font-noto-gujarati/NotoSansGujarati-Regular.ttf?url')),
  oriya: fontAt(() => import('@caotang/font-noto-oriya/NotoSansOriya-Regular.ttf?url')),
  tamil: fontAt(() => import('@caotang/font-noto-tamil/NotoSansTamil-Regular.ttf?url')),
  telugu: fontAt(() => import('@caotang/font-noto-telugu/NotoSansTelugu-Regular.ttf?url')),
  kannada: fontAt(() => import('@caotang/font-noto-kannada/NotoSansKannada-Regular.ttf?url')),
  malayalam: fontAt(() => import('@caotang/font-noto-malayalam/NotoSansMalayalam-Regular.ttf?url')),
  sinhala: fontAt(() => import('@caotang/font-noto-sinhala/NotoSansSinhala-Regular.ttf?url')),
};

/**
 * The comic PDF's lettering faces, one file each from `@caotang/font-comic-lettering` (Comic Neue for balloons and captions, Bangers for sound
 * effects). The face is the key the lettering model names, and each import is dynamic and sits inside its loader, so a comic PDF fetches only the
 * faces its pages set, and nothing is fetched before a comic is exported.
 */
const COMIC_LETTERING: Readonly<Record<ComicLetteringFace, FontLoader>> = {
  regular: fontAt(() => import('@caotang/font-comic-lettering/ComicNeue-Regular.woff?url')),
  italic: fontAt(() => import('@caotang/font-comic-lettering/ComicNeue-Italic.woff?url')),
  bold: fontAt(() => import('@caotang/font-comic-lettering/ComicNeue-Bold.woff?url')),
  'bold-italic': fontAt(() => import('@caotang/font-comic-lettering/ComicNeue-BoldItalic.woff?url')),
  sfx: fontAt(() => import('@caotang/font-comic-lettering/Bangers-Regular.woff?url')),
};

export const loadComicLetteringFontOverHttp: ComicLetteringFontLoader = (face) => COMIC_LETTERING[face]();
