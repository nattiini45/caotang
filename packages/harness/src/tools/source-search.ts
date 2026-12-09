/**
 * `source.search` — the pinned-source search row (sources-and-evidence.md §4.2). A hit names the
 * source, the page as the reader counts it, and the exact character span in the page's joined
 * projection text, so a later `source.cite` can address what the model claims it read (§5.1's
 * observation table). The row searches only the sources the turn pinned: the pin is permission,
 * and the refusal names the pin as the fix.
 *
 * The indexing is the host's — the retrieval Worker in the app, per §7 — behind `searchSources`,
 * so the harness never touches the artifact filesystem or the index itself. Nothing here writes
 * project data, so the row is read class.
 */


import { param, type ObjectSpec } from '../schema.js';

/** sources-and-evidence.md §2.2: one `source.search` response carries at most this many hits. */
export const SOURCE_SEARCH_HITS = 8;

export const sourceSearchParams: ObjectSpec = param.object(
  'Search the pinned sources for a passage. Hits name the source, the unit (a page or a block, as source.list’s map says) and the exact span; read the position with source.read before citing it. Only sources pinned in this turn\'s context choices are searched.',
  {
    query: param.string('The words or phrase to find.', { nonBlank: true }),
    sourceId: param.string('Search only this one pinned source; omit to search every pinned source.', { nonBlank: true }),
  },
  ['query'],
);

export const sourceSearchResult = param.object('The ranked hits, at most eight.', {
  hits: param.list('The hits, best first.', param.object('One hit.', {
    sourceId: param.string('The source the hit is in.'),
    page: param.integer('The page as the reader counts it, 1-based — a PDF hit carries this.'),
    block: param.string('The block’s id — a hit in an imported kind carries this. Exactly one of page and block is present.'),
    from: param.integer('The first character of the span in the unit\u2019s joined projection text.'),
    to: param.integer('One past the last character of the span.'),
    snippet: param.string('The passage around the hit.'),
  }, ['sourceId', 'from', 'to', 'snippet'])),
}, ['hits']);
