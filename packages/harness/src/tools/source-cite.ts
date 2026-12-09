/**
 * `source.cite` — the only way a citation exists (sources-and-evidence.md §5.1). Read class: it writes no
 * project data. The cited range must be a passage this turn already read — the observation table `source.read`
 * and `source.search` fill — and the quote must be a contiguous substring of it; the model's retyping is
 * replaced by the stored text, so invisible differences never enter a record. A quote the passage carries
 * more than once answers with every candidate and writes nothing, and the model cites one by its start.
 *
 * The worker registry carries only the param and result specs of this row; the pin gate, the ladder and the
 * records live in `source-cite-port.ts` on the host's side of the boundary (lazy-by-default).
 */

import { param, type ObjectSpec } from '../schema.js';

/** sources-and-evidence.md §6.1: a citation's quote carries at most this much text. */
export const SOURCE_CITE_QUOTE_CHARS = 4_000;

export const sourceCiteParams: ObjectSpec = param.object(
  'Cite a passage of a pinned source this turn read or found, with the unit, span and exact quote. The unit is a page for a PDF or a block for an imported kind — exactly one of page and block, as source.read’s spans carry them.',
  {
    sourceId: param.string('The shelf id of a pinned source.', { nonBlank: true }),
    page: param.integer('The page as the reader counts it, 1-based. For a PDF.', { minimum: 1 }),
    block: param.string('The block id, as source.read’s spans carry it. For an imported kind.', { nonBlank: true }),
    start: param.integer('The passage’s first character in the joined projection text.', { minimum: 0 }),
    end: param.integer('One past the last character of the passage.', { minimum: 1 }),
    quote: param.string('The cited text exactly.', { nonBlank: true, maxLength: SOURCE_CITE_QUOTE_CHARS }),
  },
  ['sourceId', 'start', 'end', 'quote'],
);

export const sourceCiteResult = param.object('The citation, or the candidates of a several-times quote.', {
  citation: param.object('The citation; the answer names it by its id.', {
    id: param.string('The citation’s id, c_….'),
    sourceId: param.string('The source cited.'),
    page: param.integer('The page, 1-based. Present for a PDF.'),
    block: param.string('The block id. Present for an imported kind.'),
    start: param.integer('The quote’s first character in the unit’s joined projection text.'),
    end: param.integer('One past the last character.'),
    quote: param.string('The stored text, never the model’s retyping.'),
    status: param.string('verified — checked against the stored source text.'),
  }, ['id', 'sourceId', 'start', 'end', 'quote', 'status']),
  candidates: param.list('Every occurrence; nothing is cited.', param.object('One occurrence.', {
    page: param.integer('The page, 1-based. Present for a PDF.'),
    block: param.string('The block id. Present for an imported kind.'),
    start: param.integer('The first character of this occurrence.'),
    end: param.integer('One past its last character.'),
  }, ['start', 'end'])),
}, []);
