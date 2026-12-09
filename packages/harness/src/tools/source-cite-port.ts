/**
 * The host-side `source.cite` port (sources-and-evidence.md §5.1): the pin gate, the observation-table
 * check, the §3.2 ladder against the stored projection text and the per-turn citation records live here,
 * on the host's side of the worker boundary, so none of it is in the startup path — the worker registry
 * carries only the param and result specs (lazy-by-default).
 *
 * The records are the turn's own: keyed by the turn and dropped with it, because a citation means "this
 * answer rests on this passage" and the answer is the turn's. Citing the same passage again in one turn
 * returns the record already written, so an answer cannot carry two ids for one passage.
 */

import { ok, type CommandError, type Result } from '@caotang/bus';
import { dehyphenatedWithMap, joined } from '@caotang/sources';

import { failure, invalidParams, notFound } from '../errors.js';
import type { AsyncToolPort, CallParams, ToolValue } from '../types.js';
import { pinnedSourceIds } from './source-reads.js';
import { covers, type ObservationTable } from './source-observations.js';
import type { SourceProjectionHost } from './source-reads-port.js';

/** One turn's citation record, as the row returns it and the panel renders it (§5.2). The address is the unit the anchor
 * uses: a PDF's 1-based page as the reader counts it, or a block id for an imported kind (sources-and-evidence.md §5.1). */
export type CitationRecord = {
  readonly id: string;
  readonly sourceId: string;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
  readonly status: 'verified';
} & ({ readonly page: number } | { readonly block: string });

function occurrences(text: string, quote: string): number[] {
  const out: number[] = [];
  if (quote === '') return out;
  let at = text.indexOf(quote);
  while (at !== -1) {
    out.push(at);
    at = text.indexOf(quote, at + 1);
  }
  return out;
}

/** The per-turn citation records, keyed by turn and then by the passage they cite: one passage, one id. Dropped when the turn ends. */
export interface CitationStore {
  readonly recordsOf: (turnId: string) => Map<string, CitationRecord>;
  readonly nextId: (turnId: string) => string;
  readonly of: (turnId: string) => readonly CitationRecord[];
  readonly forget: (turnId: string) => void;
}

export function createCitationStore(): CitationStore {
  const citationsByTurn = new Map<string, Map<string, CitationRecord>>();
  const counters = new Map<string, number>();
  return {
    recordsOf(turnId) {
      const records = citationsByTurn.get(turnId) ?? new Map<string, CitationRecord>();
      citationsByTurn.set(turnId, records);
      return records;
    },
    nextId(turnId) {
      const count = (counters.get(turnId) ?? 0) + 1;
      counters.set(turnId, count);
      return `c_${count}`;
    },
    of: (turnId) => [...(citationsByTurn.get(turnId)?.values() ?? [])],
    forget(turnId) {
      citationsByTurn.delete(turnId);
      counters.delete(turnId);
    },
  };
}

export function createSourceCitePort(host: SourceProjectionHost, observations: ObservationTable, citations: CitationStore): AsyncToolPort {
  return async (params: CallParams, context): Promise<Result<ToolValue, CommandError>> => {
    const sourceId = typeof params['sourceId'] === 'string' ? params['sourceId'] : '';
    const record = context.state.sources?.sources.find((source) => source.id === sourceId);
    if (record === undefined) {
      return failure(notFound(
        `The source ${sourceId} is not on the shelf.`,
        'source.list on a pinned source, or the shelf, names the sources this project holds',
      ));
    }
    if (!pinnedSourceIds(context.contextOverrides).has(sourceId)) {
      return failure(invalidParams(
        `The source ${record.title} is not pinned to this turn.`,
        'pin the source in the context choices for this request, then cite it',
        'sourceId',
      ));
    }
    const pageParam = typeof params['page'] === 'number' ? params['page'] : undefined;
    const blockParam = typeof params['block'] === 'string' ? params['block'] : undefined;
    const start = typeof params['start'] === 'number' ? params['start'] : -1;
    const end = typeof params['end'] === 'number' ? params['end'] : -1;
    const quote = typeof params['quote'] === 'string' ? params['quote'] : '';
    if ((pageParam === undefined) === (blockParam === undefined)) {
      return failure(invalidParams(
        'Exactly one of params.page and params.block names the unit.',
        'the unit is the one source.read returned in its spans: a page for a PDF, a block for an imported kind',
        pageParam === undefined && blockParam === undefined ? 'page' : 'block',
      ));
    }
    if (start < 0 || end <= start) {
      return failure(invalidParams(
        `params.start (${start}) and params.end (${end}) do not name a span.`,
        'the span is the one source.read returned in its spans, or a span inside it',
        'start',
      ));
    }
    const address = pageParam !== undefined ? { page: pageParam } as const : { block: blockParam ?? '' } as const;
    const unitName = pageParam !== undefined ? `Page ${pageParam}` : `Block ${blockParam ?? ''}`;
    // The observation check comes before the projection read: a passage the turn never read is refused
    // however the shelf looks, with the corrective read named (§5.1).
    if (!covers(observations.of(context.turnId), sourceId, address, start, end)) {
      return failure(invalidParams(
        `${unitName} of ${record.title} was not read at those lines in this turn, so it cannot be cited yet.`,
        'read the unit first — source.read with the position source.list mapped — then cite the lines it returned',
        'start',
      ));
    }
    const projection = await host.readProjection(sourceId);
    const lines = pageParam !== undefined
      ? projection?.pages?.[pageParam - 1]?.lines
      : projection?.blocks?.find((block) => block.id === blockParam)?.lines;
    if (lines === undefined) {
      return failure(invalidParams(
        `The source has no ${pageParam !== undefined ? `page ${pageParam}` : `block ${blockParam ?? ''}`} this build can read.`,
        'source.list maps the positions the projection carries',
        pageParam !== undefined ? 'page' : 'block',
      ));
    }
    const text = joined(lines);
    if (end > text.length) {
      return failure(invalidParams(
        `${unitName} carries ${text.length} characters; params.end (${end}) is past its end.`,
        'the span is the one source.read returned in its spans, or a span inside it',
        'end',
      ));
    }
    // The passage the span names, in the page's joined text. The exact ladder step first: the quote as
    // the stored text carries it.
    const passage = text.slice(start, end);
    const exact = occurrences(passage, quote);
    const addressKeyOf = (row: { readonly page?: number; readonly block?: string }): string => row.page !== undefined ? `p:${row.page}` : `b:${row.block}`;
    const wantedKey = pageParam !== undefined ? `p:${pageParam}` : `b:${blockParam ?? ''}`;
    const observationsForUnit = observations.of(context.turnId).filter((row) => row.sourceId === sourceId && addressKeyOf(row) === wantedKey);

    type Located = { readonly at: number; readonly storedQuote: string };
    let located: readonly Located[];
    if (exact.length > 0) {
      located = exact.map((at) => ({ at: start + at, storedQuote: quote }));
    } else {
      // The de-hyphenated step (§3.2): a line-break hyphen in the stored text is not part of the sentence,
      // so the quote is searched in the page's de-hyphenated form and the hit mapped back into the joined
      // form — coverage still counts in the joined form, the form the observations record.
      const forms = dehyphenatedWithMap(lines);
      if (forms.map.length === 0) {
        located = [];
      } else {
        located = occurrences(forms.text, quote).flatMap((at) => {
          const fromInJoined = forms.map[at];
          const lastInFallback = forms.map[at + quote.length - 1];
          if (fromInJoined === undefined || lastInFallback === undefined) return [];
          const endInJoined = lastInFallback + 1;
          // The span constraint binds this step exactly as it binds the exact ladder: a match outside the
          // span the caller named is not the passage they cited, however well observed it is.
          if (fromInJoined < start || endInJoined > end) return [];
          if (!observationsForUnit.some((row) => row.from <= fromInJoined && row.to >= endInJoined)) return [];
          return [{ at: fromInJoined, storedQuote: text.slice(fromInJoined, endInJoined) }];
        });
      }
    }
    if (located.length === 0) {
      return failure(invalidParams(
        'The quote is not part of the passage the span names, so nothing was cited.',
        're-read the unit with source.read, and quote the lines exactly as it returns them',
        'quote',
      ));
    }
    if (located.length > 1) {
      // The several-match case of §5.1: every occurrence comes back and nothing is written.
      const candidates = located.map((hit) => {
        const length = hit.storedQuote.length;
        return { ...address, start: hit.at, end: hit.at + length };
      });
      // De-duplicate candidates that several observed windows of one occurrence would otherwise repeat.
      const unique = candidates.filter((candidate, index) => candidates.findIndex((other) => other.start === candidate.start) === index);
      const value: ToolValue = {
        data: { candidates: unique },
        summary: `the quote occurs ${unique.length} times in the passage; nothing cited`,
        affected: [],
      };
      return ok(value);
    }
    const hit = located[0]!;
    const key = `${sourceId}:${wantedKey}:${hit.at}:${hit.at + hit.storedQuote.length}`;
    const records = citations.recordsOf(context.turnId);
    let citation = records.get(key);
    if (citation === undefined) {
      citation = {
        id: citations.nextId(context.turnId),
        sourceId,
        ...address,
        start: hit.at,
        end: hit.at + hit.storedQuote.length,
        quote: hit.storedQuote,
        status: 'verified',
      } as CitationRecord;
      records.set(key, citation);
    }
    const value: ToolValue = {
      data: {
        citation: { ...citation },
      },
      summary: `cited ${unitName.toLowerCase()} of ${record.title} as ${citation.id}`,
      affected: [],
    };
    return ok(value);
  };
}
