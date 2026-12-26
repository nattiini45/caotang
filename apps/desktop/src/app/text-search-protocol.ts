import type { CommandError, Result } from '@caotang/bus';
import type { CallParams, ToolValue } from '@caotang/harness';
import type { SearchState } from '@caotang/retrieval';

export interface TextSearchRequest {
  readonly id: number;
  readonly state: SearchState;
  readonly params: CallParams;
  readonly withheld?: ReadonlySet<string>;
}

export interface TextSearchReply {
  readonly id: number;
  readonly result: Result<ToolValue, CommandError> | null;
}

/** True when a message is the one shape the search port sends: an id, a search state with a manifest and documents, and params. */
export function isTextSearchRequest(data: unknown): data is TextSearchRequest {
  if (typeof data !== 'object' || data === null) return false;
  const { id, state, params, withheld } = data as Record<string, unknown>;
  if (!Number.isSafeInteger(id)) return false;
  if (typeof params !== 'object' || params === null) return false;
  if (withheld !== undefined && !(withheld instanceof Set)) return false;
  if (typeof state !== 'object' || state === null) return false;
  const { manifest, documents } = state as Record<string, unknown>;
  return typeof manifest === 'object' && manifest !== null && documents instanceof Map;
}

/** A source-search request (sources-and-evidence.md §4.2): the pinned sources to search, the query, and the unit texts of any source the worker has not indexed at this revision yet. */
export interface SourceSearchRequest {
  readonly id: number;
  readonly sourceQuery: string;
  readonly sourceIds: readonly string[];
  readonly index?: readonly { readonly sourceId: string; readonly revision: string; readonly units: readonly { readonly address: { readonly page: number } | { readonly block: string }; readonly text: string }[] }[];
}

export type SourceSearchHitWire = {
  readonly sourceId: string;
  readonly from: number;
  readonly to: number;
  readonly snippet: string;
} & ({ readonly page: number } | { readonly block: string });

export interface SourceSearchReply {
  readonly id: number;
  readonly hits: readonly SourceSearchHitWire[] | null;
}

/** True when a message is the source-search shape: an id, a query and the ids to search. */
export function isSourceSearchRequest(data: unknown): data is SourceSearchRequest {
  if (typeof data !== 'object' || data === null) return false;
  const { id, sourceQuery, sourceIds, index } = data as Record<string, unknown>;
  if (!Number.isSafeInteger(id)) return false;
  if (typeof sourceQuery !== 'string' || !Array.isArray(sourceIds) || sourceIds.some((entry) => typeof entry !== 'string')) return false;
  if (index !== undefined && !Array.isArray(index)) return false;
  return true;
}
