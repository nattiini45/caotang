/**
 * The locale-term loader (csl.md §4): a CSL locale file, or a style's inline `cs:locale`, read into terms, localized date
 * formats and style options. Two locales ship (en-US, de-DE); any other tag falls back to en-US and says so.
 */

import { XML_NAMESPACE, attr, childElements, readXml, type XmlElement } from '@caotang/import-read/xml';
import { refusal, type Refusal } from './refusal.js';
import { CSL_NAMESPACE, DATE_PART_NAMES } from './vocabulary.js';
import type { Attrs, DatePart } from './style.js';

export interface Term {
  readonly single: string;
  /** The plural; the same as `single` for a term the locale does not inflect. */
  readonly multiple: string;
}

export interface Locale {
  /** The `xml:lang` tag, or undefined for a style's locale that applies to every language. */
  readonly lang?: string;
  /** Terms keyed by `name`, `name/form` for a form other than long, and `name//gender-form` for gendered ordinals. */
  readonly terms: Readonly<Record<string, Term>>;
  readonly dates: { readonly text?: readonly DatePart[]; readonly numeric?: readonly DatePart[] };
  readonly options: Attrs;
}

export type LocaleReadResult = { readonly ok: true; readonly locale: Locale } | { readonly ok: false; readonly refusals: readonly Refusal[] };

/** The locales the build ships as assets. */
export const SHIPPED_LOCALES = ['en-US', 'de-DE'] as const;
export type ShippedLocale = (typeof SHIPPED_LOCALES)[number];

/** The key a term is stored under. */
export function termKey(name: string, form = 'long', genderForm?: string): string {
  const base = form === 'long' ? name : `${name}/${form}`;
  return genderForm === undefined ? base : `${base}//${genderForm}`;
}

const FORM_FALLBACK: Readonly<Record<string, readonly string[]>> = {
  long: ['long'],
  short: ['short', 'long'],
  symbol: ['symbol', 'short', 'long'],
  verb: ['verb', 'long'],
  'verb-short': ['verb-short', 'verb', 'long'],
};

/**
 * A term from the first locale in `locales` that defines it, in the form asked for or the CSL fallback form (`verb-short` →
 * `verb` → `long`, `symbol` → `short` → `long`). Locales come in priority order; the caller builds that order.
 */
export function lookupTerm(locales: readonly Locale[], name: string, form = 'long'): Term | undefined {
  for (const f of FORM_FALLBACK[form] ?? [form]) {
    for (const locale of locales) {
      const term = locale.terms[termKey(name, f)];
      if (term !== undefined) return term;
    }
  }
  return undefined;
}

/** Which shipped locale serves `tag`: an exact match, else the shipped locale of the same language, else en-US with `fellBack`. */
export function resolveLocaleTag(tag: string | undefined): { readonly tag: ShippedLocale; readonly fellBack: boolean } {
  if (tag === undefined || tag === '') return { tag: 'en-US', fellBack: false };
  const exact = SHIPPED_LOCALES.find((t) => t.toLowerCase() === tag.toLowerCase());
  if (exact !== undefined) return { tag: exact, fellBack: false };
  const language = tag.split(/[-_]/)[0]?.toLowerCase();
  const sameLanguage = SHIPPED_LOCALES.find((t) => t.split('-')[0] === language);
  if (sameLanguage !== undefined) return { tag: sameLanguage, fellBack: false };
  return { tag: 'en-US', fellBack: true };
}

/** The text directly inside `el`, its child elements left out. */
export function ownText(el: XmlElement): string {
  return el.children.map((c) => (c.type === 'text' ? c.text : '')).join('');
}

/** `el`'s attributes outside any namespace, as written, except `skip`. */
function plainAttributes(el: XmlElement, skip?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of el.attributes) if (a.ns === null && a.local !== skip && a.name !== 'xmlns') out[a.local] = a.value;
  return out;
}

/** Read one `cs:locale` element (a style's inline locale, or a locale file's root). */
export function readLocaleElement(el: XmlElement, at: string): LocaleReadResult {
  const refusals: Refusal[] = [];
  const lang = attr(el, 'lang', XML_NAMESPACE);
  const where = lang === undefined ? at : `${at}[${lang}]`;
  const terms: Record<string, Term> = {};
  const dates: { text?: DatePart[]; numeric?: DatePart[] } = {};
  let options: Record<string, string> = {};
  for (const child of childElements(el)) {
    if (child.ns !== CSL_NAMESPACE) {
      refusals.push(refusal('unknown-element', child.name, where, `<${child.name}> is not a CSL element.`));
      continue;
    }
    if (child.local === 'terms') {
      for (const term of childElements(child, 'term', CSL_NAMESPACE)) {
        const name = attr(term, 'name');
        if (name === undefined) {
          refusals.push(refusal('missing-attribute', 'name', `${where}/terms/term`, 'cs:term needs a name.'));
          continue;
        }
        const single = childElements(term, 'single', CSL_NAMESPACE)[0];
        const multiple = childElements(term, 'multiple', CSL_NAMESPACE)[0];
        const s = single !== undefined ? ownText(single) : ownText(term);
        terms[termKey(name, attr(term, 'form') ?? 'long', attr(term, 'gender-form'))] = { single: s, multiple: multiple !== undefined ? ownText(multiple) : s };
      }
    } else if (child.local === 'date') {
      const form = attr(child, 'form');
      if (form !== 'text' && form !== 'numeric') {
        refusals.push(refusal('unsupported-value', `form="${form ?? ''}"`, `${where}/date`, 'A locale date needs form="text" or form="numeric".'));
        continue;
      }
      const parts: DatePart[] = [];
      for (const part of childElements(child, 'date-part', CSL_NAMESPACE)) {
        const name = attr(part, 'name') ?? '';
        if (!DATE_PART_NAMES.has(name)) {
          refusals.push(refusal('unsupported-value', `name="${name}"`, `${where}/date[${form}]`, `The date part "${name}" is outside the citation subset.`));
          continue;
        }
        parts.push({ name: name as DatePart['name'], attrs: plainAttributes(part, 'name') });
      }
      dates[form] = parts;
    } else if (child.local === 'style-options') {
      options = plainAttributes(child);
    } else if (child.local !== 'info') {
      refusals.push(refusal('unknown-element', `cs:${child.local}`, where, `cs:${child.local} cannot appear in cs:locale.`));
    }
  }
  if (refusals.length > 0) return { ok: false, refusals };
  return { ok: true, locale: { ...(lang !== undefined ? { lang } : {}), terms, dates, options } };
}

/** Read a CSL locale file (`locales-en-US.xml`) from its text or bytes. */
export function readLocale(input: string | Uint8Array): LocaleReadResult {
  const xml = readXml(input);
  if (!xml.ok) return { ok: false, refusals: [refusal('not-xml', 'locale', 'locale', `The locale is not well-formed XML: ${xml.error.message}`)] };
  const root = xml.document.root;
  if (root.local !== 'locale' || root.ns !== CSL_NAMESPACE) return { ok: false, refusals: [refusal('not-a-locale', root.name, 'locale', 'The file is not a CSL locale (its root is not cs:locale).')] };
  return readLocaleElement(root, 'locale');
}
