/**
 * The host-side `source.search` port (sources-and-evidence.md §4.2): the pin gate, the scan refusal and the hit
 * shaping live here, on the host's side of the worker boundary, so none of it is in the startup path — the worker
 * registry carries only the param and result specs (lazy-by-default).
 */

import { ok } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { failure, invalidParams, notFound, refusal } from '../errors.js';
import type { ContextOverrides } from '@caotang/context';
import type { AsyncToolPort, CallParams, ToolValue } from '../types.js';
import { pinnedSourceIds } from './source-reads.js';
import { SOURCE_SEARCH_HITS } from './source-search.js';
import type { ObservationTable } from './source-observations.js';

/** One hit of a source search: the unit's address as the anchor uses it — the page as the reader counts it (1-based) for a PDF, the block's id for an imported kind — the exact span in the unit's joined projection text, and the snippet the model quotes back. */
export type SourceSearchHit = {
  readonly sourceId: string;
  readonly from: number;
  readonly to: number;
  readonly snippet: string;
} & ({ readonly page: number } | { readonly block: string });

/** What the host owes: the ranked hits over exactly the projections of the sources asked for, best first — or `undefined` when the index cannot answer, which the row refuses aloud rather than as an empty result. */
export interface SourceSearchHost {
  readonly searchSources: (sourceIds: readonly string[], query: string) => Promise<readonly SourceSearchHit[] | undefined>;
}

function sourceOf(state: ProjectState, sourceId: string) {
  return state.sources?.sources.find((source) => source.id === sourceId);
}

export function createSourceSearchPort(host: SourceSearchHost, observations?: ObservationTable): AsyncToolPort {
  return async (params: CallParams, context) => {
    const query = typeof params['query'] === 'string' ? params['query'].trim() : '';
    if (query === '') {
      return failure(invalidParams(
        'params.query is blank.',
        'name the words or phrase to find',
        'query',
      ));
    }
    const pinnedSet = pinnedSourceIds((context as { contextOverrides?: ContextOverrides }).contextOverrides);
    const askedId = typeof params['sourceId'] === 'string' ? params['sourceId'] : undefined;
    if (askedId !== undefined) {
      if (sourceOf(context.state, askedId) === undefined) {
        return failure(notFound(
          `The source ${askedId} is not on the shelf.`,
          'source.list on a pinned source, or the shelf, names the sources this project holds',
        ));
      }
      if (!pinnedSet.has(askedId)) {
        const record = sourceOf(context.state, askedId);
        return failure(invalidParams(
          `The source ${record?.title ?? askedId} is not pinned to this turn.`,
          'pin the source in the context choices for this request, then search it',
          'sourceId',
        ));
      }
    }
    const ids = askedId !== undefined ? [askedId] : [...pinnedSet];
    if (ids.length === 0) {
      return failure(invalidParams(
        'No source is pinned to this turn.',
        'pin a source in the context choices for this request, then search it',
        'sourceId',
      ));
    }
    // A scan carries no projection (§2): searching it is refused with its reason, never silently empty.
    const scans = ids.filter((id) => sourceOf(context.state, id)?.text === undefined);
    if (scans.length > 0) {
      const record = sourceOf(context.state, scans[0]!);
      return failure(invalidParams(
        `The source ${record?.title ?? scans[0]} is a scan: it has no text to search.`,
        're-extract its text from the inspector first, or search a source that carries text',
        'sourceId',
      ));
    }
    const answer = await host.searchSources(ids, query);
    if (answer === undefined) {
      return failure(refusal(
        'io-error',
        'Source search is unavailable. Nothing was written.',
        { correctiveHint: 'retry the search, or reopen the project in a browser with worker support' },
      ));
    }
    const hits = answer.slice(0, SOURCE_SEARCH_HITS);
    // sources-and-evidence.md §5.1: a hit's span is an observed passage, so a citation may rest on it.
    observations?.record(context.turnId, hits.map((hit) => ({ sourceId: hit.sourceId, ...('page' in hit ? { page: hit.page } : { block: hit.block }), from: hit.from, to: hit.to }) as never));
    const value: ToolValue = {
      data: { hits },
      summary: hits.length === 0 ? `no hits for ${query}` : `${hits.length} ${hits.length === 1 ? 'hit' : 'hits'} for ${query}`,
      affected: [],
    };
    return ok(value);
  };
}
