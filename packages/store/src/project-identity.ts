/**
 * The project's EPUB identity and language (epub-metadata.md). The identifier is minted once and never regenerated, because a
 * retailer dedupes a book by it (EPUB 3.3 §5.5.2); the language defaults to the app locale's subtag. A project that predates them
 * is filled in on open by {@link backfillProjectIdentity}, which only sets what is missing, so both loaders may call it.
 */

import type { Manifest } from './manifest.js';

/** The URN form every stored identifier takes (epub-metadata.md, `project.identifier.uuid`). */
export const IDENTIFIER_PREFIX = 'urn:uuid:';

/** A UUID string. The default is `crypto.randomUUID`, and a test passes its own to pin the value. */
export type UuidSource = () => string;

const defaultUuid: UuidSource = () => globalThis.crypto.randomUUID();

/** A fresh `urn:uuid:` identifier; the one generator. */
export function mintIdentifier(uuid: UuidSource = defaultUuid): string {
  return `${IDENTIFIER_PREFIX}${uuid()}`;
}

/** The stored identifier in its URN form: a bare UUID is the writer's chosen identity, so it gets the prefix rather than a refusal. */
export function identifierUrn(stored: string): string {
  return stored.startsWith(IDENTIFIER_PREFIX) ? stored : `${IDENTIFIER_PREFIX}${stored}`;
}

/**
 * The language subtag of a BCP-47 tag: `en-US` → `en`. Falls back to `en` for a tag the platform cannot parse,
 * because an EPUB with no `dc:language` is refused by epubcheck and a wrong guess is a visible, editable value.
 */
export function languageSubtag(tag: string): string {
  try {
    const subtag = new Intl.Locale(tag).language;
    return subtag === '' ? 'en' : subtag;
  } catch {
    return 'en';
  }
}

/** The app's locale as a tag: the browser's language when there is one, the runtime's otherwise. */
export function appLocale(): string {
  const nav = typeof navigator === 'undefined' ? undefined : navigator.language;
  if (typeof nav === 'string' && nav !== '') return nav;
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return 'en';
  }
}

/** The default `project.language` for a new or unset project: the language subtag of the app locale. */
export function defaultLanguage(locale: string = appLocale()): string {
  return languageSubtag(locale);
}

export interface BackfillOptions {
  /** The identifier's random part, when a test pins it. */
  readonly uuid?: UuidSource;
  /** The locale the language default is read from, when a test pins it. */
  readonly locale?: string;
}

/**
 * Fills the identifier and the language a manifest is missing, and reports which fields it set. A present identifier is never
 * replaced: the validator keeps the uuid when it drops a malformed ISBN, so only a block with no uuid string is missing one.
 */
export function backfillProjectIdentity(manifest: Manifest, options: BackfillOptions = {}): string[] {
  const project = manifest.project;
  const set: string[] = [];
  if (project.identifier === undefined) {
    project.identifier = { uuid: mintIdentifier(options.uuid) };
    set.push('project.identifier.uuid');
  }
  if (project.language === undefined) {
    project.language = defaultLanguage(options.locale);
    set.push('project.language');
  }
  return set;
}

/** The field paths a backfill may set, in the order {@link backfillProjectIdentity} reports them. */
export const BACKFILLABLE_FIELDS = ['project.identifier.uuid', 'project.language'] as const;
