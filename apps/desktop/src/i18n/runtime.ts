/**
 * The interface's catalogue runtime ([i18n.md §3.2–§3.3, §8.1](docs/architecture/i18n.md)).
 *
 * **English is compiled into the entry and is the per-message fallback.** The `en` catalogue is a
 * static import, and {@link activateEnglish} loads and activates it before `main.tsx` renders
 * anything. Every other catalogue is laid over it by {@link withEnglishFallback} before activation, so
 * an id with no translation renders its English sentence; Lingui's `_` reads only the active locale,
 * so the merge is what makes that true.
 *
 * **Other catalogues are loaded, then activated.** {@link activateCatalogue} rejects for a tag it has
 * no catalogue for and, for a catalogue it can load, activates only after the import has resolved.
 * The live switcher (`language.ts`) uses the same order.
 *
 * **The table lives in `catalogues.ts`.** That module is pure data, so settings and the picker can
 * read the tags without importing Lingui; this module adds the one loader per row. A catalogue id is
 * not a language tag: Lingui's pseudo modes are named `pseudo-LOCALE` and `pseudo-RTL`, and
 * {@link tagForCatalogueId} maps them to `en-XA` and `ar-XB`. Nothing here hands an id to `Intl`.
 *
 * **Pseudo is dev/test only.** Both pseudo imports sit behind `import.meta.env.DEV`, which Vite
 * replaces with `false` in a production build, so the production graph contains neither the catalogue
 * nor its strings. The production branch refuses a pseudo tag before importing anything.
 *
 * **Lazy chunks bring their own catalogues** (§3.3). A chunk named in `chunk-catalogues.json` has its own
 * catalogue per locale, and its entry module calls {@link registerChunkCatalogue} with its English messages (a
 * static import, so English travels inside the chunk) and one loader per other catalogue id. Registration lays
 * the English messages into the fallback base and, when another language is active, loads that language's
 * chunk catalogue; the returned promise gates the chunk's first render. Every later activation loads every
 * registered chunk's catalogue before it activates, so a failed chunk load leaves the locale untouched too.
 *
 * **One witness.** I3 converts exactly one rendered string, the Home screen's Settings button
 * (`components/Home.tsx`), to prove the transform and exercise the catalogue. I5 converts the rest.
 */

import { i18n, type Messages } from '@lingui/core';
import { t } from '@lingui/core/macro';

import {
  interfaceCatalogueForId,
  interfaceCatalogueForTag,
  pseudoCatalogues,
  type InterfaceCatalogue,
} from './catalogues.js';
import { deCatalogueUrl } from './de-catalogue-url.js';
import { messages as enMessages } from './locales/en/messages.po';

/* lingui-set comment="Interpolated values: tag" */

/** The source locale. Always shipped; the per-message fallback (§3.3). */
export const SOURCE_LOCALE_TAG = 'en';

/** A catalogue the loader can resolve: its file/id name and the language tag it is activated under. */
export type Catalogue = InterfaceCatalogue;

/** The pseudo catalogues and the valid root tags they stand for, for tests and the dev picker. */
export const PSEUDO_CATALOGUES: readonly Catalogue[] = pseudoCatalogues();

/** A tag with no catalogue in this build. */
export class UnknownCatalogueError extends Error {
  constructor(tag: string) {
    super(t`No interface catalogue is shipped for "${{ tag }}".`);
    this.name = 'UnknownCatalogueError';
  }
}

/** A pseudo catalogue asked for by a production build, where it does not exist and must not. */
export class PseudoCatalogueUnavailableError extends Error {
  constructor(tag: string) {
    super(t`The pseudo catalogue "${{ tag }}" is available only in development and tests.`);
    this.name = 'PseudoCatalogueUnavailableError';
  }
}

/* lingui-set comment="Interpolated values: name is a lazy chunk's catalogue name, id is a catalogue id" */

/** A lazy chunk's catalogue, as its entry module registers it (§3.3). */
export interface ChunkCatalogue {
  /** The name in `chunk-catalogues.json`. */
  readonly name: string;
  /** The chunk's compiled English messages, statically imported by the chunk. */
  readonly en: Messages;
  /** One loader per non-source catalogue id; the pseudo ones only behind `import.meta.env.DEV`. */
  readonly load: Readonly<Record<string, () => Promise<Messages>>>;
}

/** A chunk with no catalogue for the id being activated. */
export class MissingChunkCatalogueError extends Error {
  constructor(name: string, id: string) {
    super(t`The ${{ name }} part of the interface has no ${{ id }} catalogue.`);
    this.name = 'MissingChunkCatalogueError';
  }
}

/** The table row for a tag, or a refusal. `dev` is injectable so a test can pin the production branch. */
export function catalogueForTag(tag: string, dev: boolean = import.meta.env.DEV): Catalogue {
  const identity = interfaceCatalogueForTag(tag);
  if (identity === undefined) throw new UnknownCatalogueError(tag);
  if (identity.pseudo && !dev) throw new PseudoCatalogueUnavailableError(tag);
  return identity;
}

/** The language tag a catalogue id stands for. Throws for an id this build does not name. */
export function tagForCatalogueId(id: string): string {
  const entry = interfaceCatalogueForId(id);
  if (entry === undefined) throw new UnknownCatalogueError(id);
  return entry.tag;
}

/** Every chunk catalogue registered so far, by name. */
const chunkCatalogues = new Map<string, { readonly catalogue: ChunkCatalogue; readonly ready: Promise<void> }>();

/** The English fallback base: the entry catalogue and every registered chunk's English messages. */
let englishMessages: Messages = enMessages;

/** Failed German downloads so far; the count only makes each retry's URL new. */
let germanFailures = 0;

/**
 * The German messages. A browser caches a failed module URL for the life of the page, so importing the same
 * URL again never requests it again. After a failure the build's chunk URL is imported with a fresh query
 * instead; the first attempt is the ordinary dynamic import. Where there is no chunk file (development,
 * tests) there is no network to fail and the ordinary import is used throughout.
 */
async function loadGerman(): Promise<Messages> {
  try {
    if (germanFailures === 0 || deCatalogueUrl === undefined) {
      return (await import('./locales/de/messages.po')).messages;
    }
    const url = new URL(deCatalogueUrl, import.meta.url);
    url.searchParams.set('retry', String(germanFailures));
    return ((await import(/* @vite-ignore */ url.href)) as { messages: Messages }).messages;
  } catch (error) {
    germanFailures += 1;
    throw error;
  }
}

/**
 * A catalogue's compiled messages, in development and tests only for the pseudo rows.
 *
 * The `import.meta.env.DEV` guard is static: Vite replaces it with `false` in the build, and the two
 * dynamic imports are then unreachable and absent from `dist/`.
 */
export async function loadNonSourceCatalogue(id: string): Promise<Messages> {
  if (id === 'de') return loadGerman();
  if (import.meta.env.DEV) {
    if (id === 'pseudo-LOCALE') return (await import('./locales/pseudo-LOCALE/messages.po')).messages;
    if (id === 'pseudo-RTL') return (await import('./locales/pseudo-RTL/messages.po')).messages;
  }
  throw new PseudoCatalogueUnavailableError(id);
}

/**
 * A locale's compiled catalogue laid over the compiled English source.
 *
 * Lingui 6.10.1's `i18n._` reads only the active locale: `activate(locale, locales)` does not make it
 * fall back, and an id absent from the active catalogue renders the raw id (which is a generated hash,
 * not a sentence). Spreading English first makes every untranslated id render its English message,
 * while a translation still wins because it is spread last.
 */
export function withEnglishFallback(messages: Messages): Messages {
  return { ...englishMessages, ...messages };
}

/** One chunk's messages for a catalogue id, over its English ones. */
async function chunkMessagesFor(catalogue: ChunkCatalogue, id: string): Promise<Messages> {
  if (id === SOURCE_LOCALE_TAG) return catalogue.en;
  const load = catalogue.load[id];
  if (load === undefined) throw new MissingChunkCatalogueError(catalogue.name, id);
  return { ...catalogue.en, ...(await load()) };
}

/** The entry catalogue and every registered chunk's catalogue for an id; rejects when any of them fails. */
async function messagesFor(id: string): Promise<Messages> {
  if (id === SOURCE_LOCALE_TAG) return englishMessages;
  const loaded = new Set(chunkCatalogues.keys());
  const [entry, ...chunks] = await Promise.all([
    loadNonSourceCatalogue(id),
    ...[...chunkCatalogues.values()].map(({ catalogue }) => chunkMessagesFor(catalogue, id)),
  ]);
  // A chunk that registered while these loaded saw the old language; it joins this activation too.
  for (let late = [...chunkCatalogues.values()].filter(({ catalogue }) => !loaded.has(catalogue.name)); late.length > 0; ) {
    for (const { catalogue } of late) loaded.add(catalogue.name);
    chunks.push(...(await Promise.all(late.map(({ catalogue }) => chunkMessagesFor(catalogue, id)))));
    late = [...chunkCatalogues.values()].filter(({ catalogue }) => !loaded.has(catalogue.name));
  }
  return withEnglishFallback(Object.assign({}, ...chunks, entry) as Messages);
}

/**
 * Registers a lazy chunk's catalogue (§3.3), once per name. The English messages join the fallback base and the
 * English catalogue at once. When another language is active its chunk catalogue is loaded and laid over the
 * active one; a failed load keeps the English messages, so the chunk still renders. The promise settles when the
 * chunk's messages are in place, and never rejects, so the chunk's importer can await it before its first render.
 */
export function registerChunkCatalogue(catalogue: ChunkCatalogue): Promise<void> {
  const known = chunkCatalogues.get(catalogue.name);
  if (known !== undefined) return known.ready;
  englishMessages = { ...englishMessages, ...catalogue.en };
  // Lingui keeps the first object it is given for a locale and assigns later loads into it, so it gets a copy.
  i18n.load(SOURCE_LOCALE_TAG, { ...catalogue.en });
  const locale = i18n.locale;
  const id = locale === undefined ? undefined : interfaceCatalogueForTag(locale)?.id;
  const ready =
    locale === undefined || id === undefined || id === SOURCE_LOCALE_TAG
      ? Promise.resolve()
      : chunkMessagesFor(catalogue, id).then(
          (messages) => i18n.load(locale, messages),
          () => i18n.load(locale, { ...catalogue.en }),
        );
  chunkCatalogues.set(catalogue.name, { catalogue, ready });
  return ready;
}

/**
 * The messages a tag renders with. An unknown tag rejects; so does a pseudo tag in production. Every
 * catalogue is merged over the compiled English one, so a missing message is an English sentence rather
 * than a raw id. The English catalogue itself resolves from its table row already in the entry.
 */
export async function loadMessages(tag: string, dev?: boolean): Promise<Messages> {
  return messagesFor(catalogueForTag(tag, dev).id);
}

/**
 * Load a tag's catalogue, then activate it under its **tag** (§3.3: activation follows a successful
 * load). A failed load leaves the active locale untouched.
 */
export async function activateCatalogue(tag: string, dev?: boolean): Promise<Catalogue> {
  const entry = catalogueForTag(tag, dev);
  const messages = await messagesFor(entry.id);
  i18n.loadAndActivate({ locale: entry.tag, messages });
  return entry;
}

/** Load and activate English before the first render. Called once, from the app entry. */
export function activateEnglish(): void {
  i18n.loadAndActivate({ locale: SOURCE_LOCALE_TAG, messages: englishMessages });
}

/** The tag that is active now. The switcher publishes this to `<html lang>`; nothing here writes to the document. */
export function activeTag(): string {
  return i18n.locale ?? SOURCE_LOCALE_TAG;
}
