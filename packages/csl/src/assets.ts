/**
 * Reading the six shipped styles and the two shipped locale files (halls.md §8.1, csl.md §14). The package holds them in
 * `styles/` as plain files and reads them through a host-supplied reader, so the same text comes from the app's own origin
 * (`fetch`), from a project folder, or from the package in Node — and nothing of them is in the bundle.
 */

import type { Style } from './style.js';
import { readStyle } from './style.js';
import type { Refusal } from './refusal.js';
import type { LocaleSources } from './locale-set.js';
import type { ShippedLocale } from './locale.js';
import { CITATION_STYLES, citationStyleOf, type CitationStyle } from './styles.js';

/** The folder the styles and locales sit in, relative to the package root. */
export const STYLES_DIR = 'styles';
export const LOCALES_DIR = `${STYLES_DIR}/locales`;

/** The locale files this build ships, by tag: the engine's fallbacks when a style's own locale is unavailable. */
export const SHIPPED_LOCALE_FILES: Readonly<Partial<Record<ShippedLocale, string>>> = Object.freeze({
  'en-US': `${LOCALES_DIR}/locales-en-US.xml`,
  'de-DE': `${LOCALES_DIR}/locales-de-DE.xml`,
});

/** Reads a file of the style set, at a path relative to the package root: `styles/apa.csl`. */
export type StyleFileReader = (path: string) => Promise<string | Uint8Array>;

export type LoadedStyle = { readonly ok: true; readonly style: Style; readonly citation: CitationStyle } | { readonly ok: false; readonly refusals: readonly Refusal[] };

/**
 * One shipped style, read and parsed. A file the host cannot read is a refusal naming the style, never a throw: a compile
 * that asked for a style the build holds but the host cannot load has to tell the writer which one and stop.
 */
export async function loadCitationStyle(id: string, read: StyleFileReader): Promise<LoadedStyle> {
  const citation = citationStyleOf(id);
  if (citation === undefined) {
    return {
      ok: false,
      refusals: [
        {
          code: 'unknown-style',
          name: id,
          at: 'style',
          message: `"${id}" is not a citation style this build ships. The styles are ${CITATION_STYLES.map((style) => style.id).join(', ')}.`,
        },
      ],
    };
  }
  const path = `${STYLES_DIR}/${citation.file}`;
  let text: string | Uint8Array;
  try {
    text = await read(path);
  } catch (error) {
    return {
      ok: false,
      refusals: [
        {
          code: 'style-unreadable',
          name: path,
          at: 'style',
          message: `The ${citation.title} style could not be read (${error instanceof Error ? error.message : String(error)}).`,
        },
      ],
    };
  }
  const read_ = readStyle(text);
  if (!read_.ok) return { ok: false, refusals: read_.refusals };
  const style = read_.style;
  // A file whose class disagrees with the table would write markers for a style that wants parentheses, so the disagreement is
  // the table's bug and a refusal rather than a silent mode change.
  if ((style.class === 'note') !== citation.note) {
    return {
      ok: false,
      refusals: [
        {
          code: 'style-mismatch',
          name: citation.id,
          at: 'style',
          message: `The ${citation.title} style is a ${style.class} style, and this build holds it as a ${citation.note ? 'note' : 'in-text'} one.`,
        },
      ],
    };
  }
  return { ok: true, style, citation };
}

/**
 * The shipped locale files, read. A file the host cannot read is left out of the set rather than failing the compile: the
 * engine then renders with the style's own inline terms and its built-in English fallbacks, which is what a missing locale has
 * always meant (csl.md §4).
 */
export async function loadLocaleSources(read: StyleFileReader): Promise<LocaleSources> {
  const out: Partial<Record<ShippedLocale, string | Uint8Array>> = {};
  for (const [tag, path] of Object.entries(SHIPPED_LOCALE_FILES) as [ShippedLocale, string][]) {
    try {
      out[tag] = await read(path);
    } catch {
      // Left out: the style's inline terms and the engine's fallbacks are what render.
    }
  }
  return out;
}
