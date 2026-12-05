import { textSearchPort } from '@caotang/harness/text-search';
import type { SearchState } from '@caotang/retrieval';
import { isTextSearchRequest, type TextSearchReply } from './text-search-protocol.js';

let state: SearchState | undefined;
self.onmessage = ({ data }: MessageEvent<unknown>) => {
  if (!isTextSearchRequest(data)) {
    const id = (data as { id?: unknown } | null)?.id;
    if (Number.isSafeInteger(id)) self.postMessage({ id: id as number, result: null } satisfies TextSearchReply);
    return;
  }
  state ??= data.state;
  Object.assign(state, data.state);
  let result: TextSearchReply['result'];
  try {
    result = textSearchPort(data.params, { state, withheld: data.withheld });
  } catch {
    result = null;
  }
  self.postMessage({ id: data.id, result } satisfies TextSearchReply);
};
