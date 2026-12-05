/**
 * The six styles the halls ship (halls.md §8.1), as data: the id a recipe names, the file it is read from and the classes it
 * renders in. The files themselves live beside this module in `styles/`, each with the CSL project's own metadata and the
 * CC BY-SA 3.0 licence THIRD-PARTY-NOTICES.md carries, and they are read by a host's loader — the app fetches them from its
 * own origin, Node reads them from the package — so no style text ships in the bundle.
 */

/** One shipped style: the id a recipe's `citationStyle` names. */
export interface CitationStyle {
  readonly id: string;
  /** The style's own title, as its `cs:info` gives it. */
  readonly title: string;
  /** The file name under `styles/`. */
  readonly file: string;
  /** Whether the style is a note style (`class="note"`), which writes footnote markers rather than parentheses. */
  readonly note: boolean;
}

/** The shipped styles, in the order the recipe's picker lists them: the two the halls use most first. */
export const CITATION_STYLES: readonly CitationStyle[] = Object.freeze([
  Object.freeze({ id: 'apa', title: 'APA', file: 'apa.csl', note: false }),
  Object.freeze({ id: 'chicago-author-date', title: 'Chicago author-date', file: 'chicago-author-date.csl', note: false }),
  Object.freeze({ id: 'chicago-notes-bibliography', title: 'Chicago notes and bibliography', file: 'chicago-notes-bibliography.csl', note: true }),
  Object.freeze({ id: 'din-1505-2', title: 'DIN 1505-2', file: 'din-1505-2.csl', note: false }),
  Object.freeze({ id: 'harvard-cite-them-right', title: 'Cite Them Right Harvard', file: 'harvard-cite-them-right.csl', note: false }),
  Object.freeze({ id: 'oscola', title: 'OSCOLA', file: 'oscola.csl', note: true }),
]);

/** The ids a recipe's `citationStyle` may name, in the picker's order. */
export const CITATION_STYLE_IDS: readonly string[] = Object.freeze(CITATION_STYLES.map((style) => style.id));

/** The style an id names, or `undefined` when the build does not ship it. */
export function citationStyleOf(id: string): CitationStyle | undefined {
  return CITATION_STYLES.find((style) => style.id === id);
}

/** Whether an id names a shipped style: the check a recipe's option is validated against. */
export function isCitationStyleId(id: unknown): id is string {
  return typeof id === 'string' && CITATION_STYLES.some((style) => style.id === id);
}
