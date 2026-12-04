/**
 * The CSL 1.0.2 vocabulary the reader checks a style and an item against (csl.md §2). A name on these lists is readable; a
 * name that is not is refused by name, never rendered approximately.
 */

/** The namespace every CSL element lives in. */
export const CSL_NAMESPACE = 'http://purl.org/net/xbiblio/csl';

export const NAME_VARIABLES: ReadonlySet<string> = new Set([
  'author', 'chair', 'collection-editor', 'compiler', 'composer', 'container-author', 'contributor', 'curator', 'director',
  'editor', 'editorial-director', 'editor-translator', 'executive-producer', 'guest', 'host', 'illustrator', 'interviewer',
  'narrator', 'organizer', 'original-author', 'performer', 'producer', 'recipient', 'reviewed-author', 'script-writer',
  'series-creator', 'translator',
]);

export const DATE_VARIABLES: ReadonlySet<string> = new Set([
  'accessed', 'available-date', 'event-date', 'issued', 'original-date', 'submitted',
]);

export const NUMBER_VARIABLES: ReadonlySet<string> = new Set([
  'chapter-number', 'citation-number', 'collection-number', 'edition', 'first-reference-note-number', 'issue', 'locator',
  'number', 'number-of-pages', 'number-of-volumes', 'page', 'page-first', 'part-number', 'printing-number', 'section',
  'supplement-number', 'version', 'volume',
]);

export const STANDARD_VARIABLES: ReadonlySet<string> = new Set([
  'abstract', 'annote', 'archive', 'archive_collection', 'archive_location', 'archive-place', 'authority', 'call-number',
  'citation-key', 'citation-label', 'collection-title', 'container-title', 'container-title-short', 'dimensions', 'division',
  'DOI', 'event', 'event-title', 'event-place', 'genre', 'ISBN', 'ISSN', 'jurisdiction', 'keyword', 'language', 'license',
  'medium', 'note', 'original-publisher', 'original-publisher-place', 'original-title', 'part-title', 'PMCID', 'PMID',
  'publisher', 'publisher-place', 'references', 'reviewed-genre', 'reviewed-title', 'scale', 'source', 'status', 'title',
  'title-short', 'URL', 'volume-title', 'volume-title-short', 'year-suffix',
]);

/** Whether `name` is a variable CSL 1.0.2 defines, of any kind. */
export function isKnownVariable(name: string): boolean {
  return NAME_VARIABLES.has(name) || DATE_VARIABLES.has(name) || NUMBER_VARIABLES.has(name) || STANDARD_VARIABLES.has(name);
}

/** The CSL 1.0.2 item types. */
export const ITEM_TYPES: ReadonlySet<string> = new Set([
  'article', 'article-journal', 'article-magazine', 'article-newspaper', 'bill', 'book', 'broadcast', 'chapter', 'classic',
  'collection', 'dataset', 'document', 'entry', 'entry-dictionary', 'entry-encyclopedia', 'event', 'figure', 'graphic',
  'hearing', 'interview', 'legal_case', 'legislation', 'manuscript', 'map', 'motion_picture', 'musical_score', 'pamphlet',
  'paper-conference', 'patent', 'performance', 'periodical', 'personal_communication', 'post', 'post-weblog', 'regulation',
  'report', 'review', 'review-book', 'software', 'song', 'speech', 'standard', 'thesis', 'treaty', 'webpage',
]);

/** The locator labels the subset renders (page, chapter, section, paragraph, figure, note). */
export const LOCATOR_LABELS: ReadonlySet<string> = new Set(['page', 'chapter', 'section', 'paragraph', 'figure', 'note']);

/** Every locator type CSL 1.0.2 defines, which a `locator` condition may test. */
export const LOCATOR_TYPES: ReadonlySet<string> = new Set([
  'act', 'appendix', 'article-locator', 'book', 'canon', 'chapter', 'column', 'elocation', 'equation', 'figure', 'folio',
  'issue', 'line', 'note', 'opus', 'page', 'paragraph', 'part', 'rule', 'scene', 'section', 'sub-verbo', 'supplement',
  'table', 'timestamp', 'title-locator', 'verse', 'volume',
]);

/** The date parts the subset renders; `season` and eras are out. */
export const DATE_PART_NAMES: ReadonlySet<string> = new Set(['year', 'month', 'day']);

/** The `choose` conditions CSL 1.0.2 defines; all are read. */
export const CONDITIONS = ['disambiguate', 'is-numeric', 'is-uncertain-date', 'locator', 'position', 'type', 'variable'] as const;
export type ConditionName = (typeof CONDITIONS)[number];

/** Elements outside the subset, refused by name with the reason the writer sees. */
export const REFUSED_ELEMENTS: ReadonlyMap<string, string> = new Map([
  ['institution', 'Institutional authors (cs:institution) are outside the citation subset.'],
  ['institution-part', 'Institutional author parts (cs:institution-part) are outside the citation subset.'],
  ['alternative', 'Alternative-language fields (cs:alternative) are outside the citation subset.'],
  ['name-part', 'Per-part name formatting (cs:name-part) is outside the citation subset.'],
  ['intext', 'A separate in-text layout (cs:intext) is outside the citation subset.'],
]);
