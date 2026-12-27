/**
 * The translation statistics and catalogue readers shared by `check-translations.mjs`, `translation-report.mjs` and the
 * build: the committed `.po` catalogues are the source of truth, and the picker's completion figures are computed from
 * them at dev, build and test time rather than read from a committed file.
 *
 * This module stays free of the extraction and compiler dependencies (`typescript`, `@lingui/cli`), so Vite and Vitest
 * can load it for their configs without pulling the tooling into the build.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parsePoFile } from '@lingui/format-po';

/** The committed catalogues, relative to the repository root. */
export const LOCALES_ROOT = 'apps/desktop/src/i18n/locales';

/** The source locale; its catalogue is compared for drift, never for completion. */
export const SOURCE_LOCALE = 'en';

/** Dev/test catalogues with no translators; they are not picker entries. */
export const PSEUDO_LOCALES = new Set(['pseudo-LOCALE', 'pseudo-RTL']);

/** The fields of one locale's statistics, in this order. */
export const STATS_FIELDS = ['total', 'translated', 'untranslated', 'missing', 'fuzzy', 'sameAsEnglish', 'completion'];

/** The entry catalogue's name; a lazy chunk's catalogue is `chunks/<name>`. */
export const ENTRY_CATALOGUE = 'messages';

/** Reads every committed `<locale>/<name>.po` of one catalogue, keyed by locale. */
export function readCatalogues(cataloguesRoot, name = ENTRY_CATALOGUE) {
  const catalogues = {};
  for (const entry of readdirSync(cataloguesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(cataloguesRoot, entry.name, `${name}.po`);
    if (!existsSync(path)) continue;
    catalogues[entry.name] = { path, catalog: parsePoFile(readFileSync(path, 'utf8')) };
  }
  return catalogues;
}

/** The catalogue names under a locales root: the entry catalogue, then every chunk catalogue the source locale has. */
export function catalogueNames(cataloguesRoot) {
  const chunks = join(cataloguesRoot, SOURCE_LOCALE, 'chunks');
  const names = existsSync(chunks)
    ? readdirSync(chunks).filter((file) => file.endsWith('.po')).map((file) => `chunks/${file.slice(0, -3)}`).sort()
    : [];
  return [ENTRY_CATALOGUE, ...names];
}

/** Every catalogue under a locales root, keyed by catalogue name, then by locale. */
export function readCatalogueSets(cataloguesRoot) {
  return Object.fromEntries(catalogueNames(cataloguesRoot).map((name) => [name, readCatalogues(cataloguesRoot, name)]));
}

/** The non-obsolete items of a parsed catalogue. */
export function activeItems(catalog) {
  return catalog.items.filter((item) => !item.obsolete);
}

/** The entries of one catalogue set, in locale order. */
export function sortedCatalogues(catalogues) {
  return Object.entries(catalogues).sort(([a], [b]) => a.localeCompare(b));
}

/** The target locales: the source and the pseudo catalogues are checked for drift or compile, never counted as translations. */
export function targetCatalogues(catalogues) {
  return sortedCatalogues(catalogues).filter(([locale]) => locale !== SOURCE_LOCALE && !PSEUDO_LOCALES.has(locale));
}

export function formsOf(item) {
  return Array.isArray(item.msgstr) ? item.msgstr : [String(item.msgstr ?? '')];
}

export function isMissing(item) {
  return formsOf(item).every((form) => form.trim() === '');
}

export function isFuzzy(item) {
  return item.flags.fuzzy === true || item.flags.fuzzy === 'true';
}

export function itemLabel(item) {
  return item.msgctxt ? `${item.msgctxt}\u0004${item.msgid}` : item.msgid;
}

/** Statistics for one parsed catalogue. */
export function localeStats(catalog, sourceCatalog) {
  const items = activeItems(catalog);
  const sourceItems = new Map(activeItems(sourceCatalog ?? { items: [] }).map((item) => [itemLabel(item), item]));
  let translated = 0;
  let untranslated = 0;
  let missing = 0;
  let fuzzy = 0;
  let sameAsEnglish = 0;
  for (const item of items) {
    const missingForm = isMissing(item);
    const fuzzyForm = isFuzzy(item);
    if (missingForm) missing += 1;
    if (fuzzyForm) fuzzy += 1;
    if (missingForm || fuzzyForm) {
      untranslated += 1;
      continue;
    }
    translated += 1;
    const form = formsOf(item)[0] ?? '';
    const sourceItem = sourceItems.get(itemLabel(item));
    const english = sourceItem !== undefined && !isMissing(sourceItem) ? (formsOf(sourceItem)[0] ?? '') : item.msgid;
    if (!item.msgid_plural && form === english) sameAsEnglish += 1;
  }
  const total = items.length;
  const completion = total === 0 ? 0 : Math.round((translated / total) * 1000) / 10;
  return { total, translated, untranslated, missing, fuzzy, sameAsEnglish, completion };
}

/** The statistics document: shippable target locales only, sorted, no timestamp. */
export function computeStats(catalogues) {
  const locales = {};
  for (const [locale, { catalog }] of targetCatalogues(catalogues)) {
    locales[locale] = localeStats(catalog, catalogues[SOURCE_LOCALE]?.catalog);
  }
  return { sourceLocale: SOURCE_LOCALE, locales };
}

/**
 * The statistics of every catalogue. `catalogues` keeps each catalogue's own counts; `locales` is what the picker
 * reads, and counts each message once even when a chunk shares it with the entry, so a language is complete only
 * when every catalogue is.
 */
export function computeStatsForSets(sets) {
  const catalogues = {};
  for (const name of Object.keys(sets).sort()) catalogues[name] = computeStats(sets[name]).locales;
  const merged = {};
  for (const name of Object.keys(sets).sort()) {
    for (const [locale, { path, catalog }] of Object.entries(sets[name])) {
      const into = (merged[locale] ??= { path, catalog: { items: [] }, seen: new Set() });
      for (const item of activeItems(catalog)) {
        if (into.seen.has(itemLabel(item))) continue;
        into.seen.add(itemLabel(item));
        into.catalog.items.push(item);
      }
    }
  }
  return { ...computeStats(merged), catalogues };
}

/** The canonical stats serialisation: catalogue and locale keys sorted, fixed field order, two spaces, one newline. */
export function renderStats(stats) {
  const ordered = (perLocale) =>
    Object.fromEntries(
      Object.keys(perLocale)
        .sort()
        .map((locale) => [locale, Object.fromEntries(STATS_FIELDS.map((field) => [field, perLocale[locale][field]]))]),
    );
  const document = { sourceLocale: SOURCE_LOCALE, locales: ordered(stats.locales) };
  if (stats.catalogues !== undefined) {
    document.catalogues = Object.fromEntries(
      Object.keys(stats.catalogues)
        .sort()
        .map((name) => [name, ordered(stats.catalogues[name])]),
    );
  }
  return `${JSON.stringify(document, null, 2)}\n`;
}

/**
 * The picker's statistics for a repository checkout: reads the committed catalogues and fails loudly with what is missing
 * when they cannot be parsed or the source catalogue is absent, so a build never ships empty or stale numbers.
 */
export function deriveStats(repoRoot) {
  const cataloguesRoot = join(repoRoot, LOCALES_ROOT);
  if (!existsSync(cataloguesRoot)) throw new Error(`No translation catalogues at ${LOCALES_ROOT} under ${repoRoot}`);
  const sets = readCatalogueSets(cataloguesRoot);
  for (const [name, catalogues] of Object.entries(sets)) {
    if (catalogues[SOURCE_LOCALE] === undefined) {
      throw new Error(`No ${SOURCE_LOCALE} catalogue for ${name} at ${LOCALES_ROOT} under ${repoRoot}`);
    }
  }
  const stats = computeStatsForSets(sets);
  return { stats, json: renderStats(stats) };
}
