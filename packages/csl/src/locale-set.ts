/**
 * The locales a render reads (csl.md §4): the shipped en-US and de-DE term sets, plus a style's own inline locales, in the
 * order CSL 1.0.2's locale selection uses. A style (or a citation) that names a language the build does not ship reads
 * en-US, and the caller is told it fell back.
 */

import {
  SHIPPED_LOCALES,
  lookupTerm,
  readLocale,
  resolveLocaleTag,
  type Locale,
  type ShippedLocale,
  type Term,
} from './locale.js';
import type { Refusal } from './refusal.js';

/** The locale files the app ships, by tag, as text. H-11c fills these from the fetched assets. */
export type LocaleSources = Readonly<Partial<Record<ShippedLocale, string | Uint8Array>>>;

export interface LocaleSet {
  /** The tag the citations render in, after the fallback rule. */
  readonly tag: ShippedLocale;
  /** Whether the language asked for was not shipped and en-US was used instead. */
  readonly fellBack: boolean;
  /** In lookup order: the style's matching inline locales, then the shipped locale, then en-US. */
  readonly locales: readonly Locale[];
  readonly refusals: readonly Refusal[];
}

function langOf(locale: Locale): string | undefined {
  return locale.lang;
}

/** Whether an inline locale applies to `tag`: the same language, or a locale with no `xml:lang` at all. */
function applies(locale: Locale, tag: string, exact: boolean): boolean {
  const lang = langOf(locale);
  if (lang === undefined || lang === '') return true;
  const a = lang.toLowerCase();
  const b = tag.toLowerCase();
  return exact ? a === b : a.split(/[-_]/)[0] === b.split(/[-_]/)[0];
}

/**
 * Build the locale set for a render. `sources` carries the shipped locale files; a missing one simply means terms come
 * from the style's inline locales and the fallbacks already in the style.
 */
export function localeSetFor(tag: string | undefined, inline: readonly Locale[], sources: LocaleSources = {}): LocaleSet {
  const resolved = resolveLocaleTag(tag);
  const refusals: Refusal[] = [];
  const shipped: Locale[] = [];
  for (const wanted of [resolved.tag, 'en-US'] as const) {
    if (shipped.some((l) => l.lang === wanted)) continue;
    const text = sources[wanted];
    if (text === undefined) continue;
    const read = readLocale(text);
    if (read.ok) shipped.push(read.locale);
    else refusals.push(...read.refusals);
  }
  const exactInline = inline.filter((l) => applies(l, resolved.tag, true));
  const languageInline = inline.filter((l) => applies(l, resolved.tag, false) && !exactInline.includes(l));
  const shippedForTag = shipped.filter((l) => l.lang === resolved.tag);
  const shippedEn = shipped.filter((l) => l.lang === 'en-US');
  return {
    tag: resolved.tag,
    fellBack: resolved.fellBack,
    locales: [...exactInline, ...languageInline, ...shippedForTag, ...shippedEn],
    refusals,
  };
}

/** A term in the set, in the form asked for with CSL's fallbacks. */
export function termOf(set: LocaleSet, name: string, form = 'long'): Term | undefined {
  return lookupTerm(set.locales, name, form);
}

/** The style options the locales set (`cs:style-options`), nearest first. */
export function styleOptionsOf(set: LocaleSet): Readonly<Record<string, string>>[] {
  return set.locales.map((l) => l.options);
}

export { SHIPPED_LOCALES };
