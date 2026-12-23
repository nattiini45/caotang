/**
 * The interface catalogues this build can activate ([i18n.md §3.1, §3.3](docs/architecture/i18n.md)): the one place an id and its
 * language tag are written down. It is pure data, so settings validation, the picker and the formatter-locale decision read the tags
 * without importing Lingui or a `.po`; the runtime (`runtime.ts`) adds each loader. A catalogue id is not a language tag: Lingui's
 * pseudo modes `pseudo-LOCALE` and `pseudo-RTL` are activated under `en-XA` and `ar-XB`, and only the runtime maps one to the other.
 */

/** One catalogue: its file/id name and the root language tag it is activated under. */
export interface InterfaceCatalogue {
  readonly id: string;
  /** A valid BCP-47 tag, and what `Intl` may receive. */
  readonly tag: string;
  /** True for a dev/test pseudo catalogue, which a production build must refuse. */
  readonly pseudo: boolean;
}

/**
 * Every catalogue this build can activate, in picker order. A real language joins when its `.po` file
 * does (§3.3): add its id, tag and `pseudo: false` here and a loader in the runtime.
 */
export const INTERFACE_CATALOGUES: readonly InterfaceCatalogue[] = [
  { id: 'en', tag: 'en', pseudo: false },
  { id: 'de', tag: 'de', pseudo: false },
  { id: 'pseudo-LOCALE', tag: 'en-XA', pseudo: true },
  { id: 'pseudo-RTL', tag: 'ar-XB', pseudo: true },
];

/** The catalogues this build can activate, English first; pseudo entries only when `dev` is true. */
export function catalogueTags(dev: boolean): readonly string[] {
  return INTERFACE_CATALOGUES.filter((entry) => dev || !entry.pseudo).map((entry) => entry.tag);
}

/**
 * True when two interface-language settings (a tag or `'system'`) name the same choice. Stored settings are canonical already
 * (`normalizeInterfaceLanguage`); ignoring case absorbs a mixed-case caller or a hand-edited record.
 */
export function sameLanguageSetting(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** The pseudo catalogues, for tests and the developer-exposed picker. */
export function pseudoCatalogues(): readonly InterfaceCatalogue[] {
  return INTERFACE_CATALOGUES.filter((entry) => entry.pseudo);
}

/** The catalogue with this tag, when this build names it. */
export function interfaceCatalogueForTag(tag: string): InterfaceCatalogue | undefined {
  return INTERFACE_CATALOGUES.find((entry) => entry.tag === tag);
}

/** The catalogue with this id, when this build names it. */
export function interfaceCatalogueForId(id: string): InterfaceCatalogue | undefined {
  return INTERFACE_CATALOGUES.find((entry) => entry.id === id);
}
