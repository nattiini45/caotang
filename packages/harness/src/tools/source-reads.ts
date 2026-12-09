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
  'Map one pinned source: its positions in reading order with the first words each carries, so a later source.read can aim at the answer’s position. A PDF’s positions are its pages, an imported kind’s its blocks.',
  {
    sourceId: param.string('The shelf id of a source pinned to this turn.', { nonBlank: true }),
  },
  ['sourceId'],
);

export const sourceListResult = param.object('The pinned source and its position map.', {
  source: param.object('The source this map reads.', {
    id: param.string('The shelf id.'),
    title: param.string('The record title.'),
    kind: param.string('pdf, text, or a later shelf kind.'),
  }, ['id', 'title', 'kind']),
  positions: param.list('Every position in reading order, with the unit address and the first words it carries.', param.object('One position of the projection.', {
    position: param.integer('The position in reading order, 1-based.'),
    page: param.integer('The unit’s page as the reader counts it, 1-based — for a PDF the same number the position carries. Present for a PDF.'),
    block: param.string('The unit’s block id as the anchor addresses it. Present for an imported kind.'),
    lead: param.string('The first words of the unit, or empty for a figure page.'),
  }, ['position', 'lead'])),
  positionCount: param.integer('How many positions the projection carries.'),
  annotations: param.integer('How many highlights and notes the source carries.'),
}, ['source', 'positions', 'positionCount', 'annotations']);

/* ------------------------------------------------------------------ *
 * source.read
 * ------------------------------------------------------------------ */

export const sourceReadParams: ObjectSpec = param.object(
  "Read a position range of one pinned source's text, as source.list numbers them. At most 8,000 characters come back; a longer range continues at nextOffset.",
  {
    sourceId: param.string('The shelf id of a source pinned to this turn.', { nonBlank: true }),
    from: param.integer('The first position to read, at least 1.', { minimum: 1 }),
    to: param.integer('The last position to read, at least from; omit for one position.', { minimum: 1 }),
    offset: param.integer('The character offset into the first position, for a continuation. Omit for the start.', { minimum: 0 }),
  },
  ['sourceId', 'from'],
);

export const sourceReadResult = param.object('The position range text under the response cap.', {
  sourceId: param.string('The source read.'),
  text: param.string("The positions' text in reading order, one blank line between positions."),
  from: param.integer('The first position read, 1-based.'),
  to: param.integer('The last position read, 1-based.'),
  spans: param.list('The span of each position in this response: its unit address and the offsets into that unit\u2019s joined projection text, so a citation can address what was read.', param.object('One unit\u2019s observed span.', {
    page: param.integer('The unit’s page as the reader counts it, 1-based — the same number the position carries for a PDF. Present for a PDF.'),
    block: param.string('The unit’s block id as the anchor addresses it. Present for an imported kind.'),
    from: param.integer('The first character observed in the unit\u2019s joined projection text.'),
    to: param.integer('One past the last character observed.'),
  }, ['from', 'to'])),
  nextOffset: param.object('Where a continuation starts when the cap cut the range short; absent when the range is fully read.', {
    position: param.integer('The position the continuation starts on, 1-based.'),
    offset: param.integer('The character offset into that position.'),
  }, ['position', 'offset']),
}, ['sourceId', 'text', 'from', 'to', 'spans']);
