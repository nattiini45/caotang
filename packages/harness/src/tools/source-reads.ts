/**
 * The pinned-source read rows — sources-and-evidence.md §4.2. `source.list` maps one pinned
 * source's pages, `source.read` returns a page range under its character cap with a continuation
 * offset, and both refuse a source the turn has not pinned, naming the pin as the fix.
 *
 * The projection bytes are the host's: the ports are factories given a `readProjection` that
 * reads `sources/<id>.text.json`, so the harness never touches the artifact filesystem itself.
 * Nothing here writes project data, so the rows are read class and dispatch no command.
 */


import { param, type ObjectSpec } from '../schema.js';
import type { ContextOverrides } from '@caotang/context';

/** sources-and-evidence.md §2.2: one `source.read` response carries at most this much text. */
export const SOURCE_READ_CHARS = 8_000;

/** The pin is permission (§4.2): the source ids this turn's context choices pin. */
export function pinnedSourceIds(overrides: ContextOverrides | undefined): ReadonlySet<string> {
  return new Set((overrides?.include ?? []).filter((ref) => ref.kind === 'source').map((ref) => ref.id));
}

/* ------------------------------------------------------------------ *
 * source.list
 * ------------------------------------------------------------------ */

export const sourceListParams: ObjectSpec = param.object(
  'Map one pinned source: its pages in order, each with the first words it carries, so a later source.read can aim at the page the answer is on.',
  {
    sourceId: param.string('The shelf id of a source pinned to this turn.', { nonBlank: true }),
  },
  ['sourceId'],
);

export const sourceListResult = param.object('The pinned source and its page map.', {
  source: param.object('The source this map reads.', {
    id: param.string('The shelf id.'),
    title: param.string('The record title.'),
    kind: param.string('pdf, or a later shelf kind.'),
  }, ['id', 'title', 'kind']),
  pages: param.list('Every page, in order, with the first words it carries.', param.object('One page of the projection.', {
    page: param.integer('The page as the reader counts it, 1-based.'),
    lead: param.string('The first words of the page, or empty for a figure page.'),
  }, ['page', 'lead'])),
  pageCount: param.integer('How many pages the projection carries.'),
  annotations: param.integer('How many highlights and notes the source carries.'),
}, ['source', 'pages', 'pageCount', 'annotations']);

/* ------------------------------------------------------------------ *
 * source.read
 * ------------------------------------------------------------------ */

export const sourceReadParams: ObjectSpec = param.object(
  "Read a page range of one pinned source's text. Pages count as the reader shows them, 1-based. At most 8,000 characters come back; a longer range continues at nextOffset.",
  {
    sourceId: param.string('The shelf id of a source pinned to this turn.', { nonBlank: true }),
    from: param.integer('The first page to read, at least 1.', { minimum: 1 }),
    to: param.integer('The last page to read, at least from; omit for one page.', { minimum: 1 }),
    offset: param.integer('The character offset into the first page to start at, for a continuation. Omit for the page start.', { minimum: 0 }),
  },
  ['sourceId', 'from'],
);

export const sourceReadResult = param.object('The page range text under the response cap.', {
  sourceId: param.string('The source read.'),
  text: param.string("The pages' text in reading order, one blank line between pages."),
  from: param.integer('The first page read, 1-based.'),
  to: param.integer('The last page read, 1-based.'),
  spans: param.list('The span of each page in this response: its page and the offsets into that page\u2019s joined projection text, so a citation can address what was read.', param.object('One page\u2019s observed span.', {
    page: param.integer('The page, 1-based.'),
    from: param.integer('The first character observed in the page\u2019s joined projection text.'),
    to: param.integer('One past the last character observed.'),
  }, ['page', 'from', 'to'])),
  nextOffset: param.object('Where a continuation starts when the cap cut the range short; absent when the range is fully read.', {
    page: param.integer('The page the continuation starts on, 1-based.'),
    offset: param.integer('The character offset into that page.'),
  }, ['page', 'offset']),
}, ['sourceId', 'text', 'from', 'to', 'spans']);
