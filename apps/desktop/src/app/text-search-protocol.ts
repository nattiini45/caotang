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
