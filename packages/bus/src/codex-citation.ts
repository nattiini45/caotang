/**
 * A `source` entry's bibliography line (halls.md §4.3, csl.md §14), as the field list, the shapes each field is written in and the
 * limits a name and a year carry. One table, because the command's validator and the manifest's loader each check the same six, and a
 * second copy of them is a second place for the two to disagree.
 */

/** The fields a citation carries, in the order the manifest writes them. */
export const CITATION_FIELDS = ['bibliographyKey', 'type', 'authors', 'year', 'title', 'publisher'] as const;

export type CitationField = (typeof CITATION_FIELDS)[number];

/** A citation's author list, and the years a citation may carry: a printing year, never one far enough away to be a typo for another. */
export const CITATION_AUTHORS_MAX = 20;
export const CITATION_YEAR_MIN = 1;
export const CITATION_YEAR_MAX = 2200;

/** The CSL item types a `source` entry may declare (csl.md §14): the ones the halls' styles render. */
export const CITATION_ITEM_TYPES: readonly string[] = ['book', 'article-journal', 'chapter', 'report', 'thesis', 'webpage', 'legal_case', 'legislation'];

/** What one field is written as: the test it must pass, and the words a refusal names it by. */
export const CITATION_FIELD_SHAPES: Readonly<Record<CitationField, [(value: unknown) => boolean, string]>> = Object.freeze({
  bibliographyKey: [(value) => typeof value === 'string', 'a string'],
  type: [(value) => typeof value === 'string', 'a string'],
  authors: [(value) => Array.isArray(value) && value.every((author) => typeof author === 'string'), 'a list of names'],
  year: [(value) => typeof value === 'number' && Number.isSafeInteger(value), 'a whole year'],
  title: [(value) => typeof value === 'string', 'a string'],
  publisher: [(value) => typeof value === 'string', 'a string'],
});
