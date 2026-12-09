import { textSearchPort } from '@caotang/harness/text-search';
import type { SearchState } from '@caotang/retrieval';
import type { SourceLexicalIndex } from '@caotang/retrieval/source-index';
import { isSourceSearchRequest, isTextSearchRequest, type SourceSearchReply, type TextSearchReply } from './text-search-protocol.js';

let state: SearchState | undefined;
// The pinned-source index (sources-and-evidence.md §7) is lazy-imported on the first source search: nothing of it is
// in the startup path (lazy-by-default). One more text source in this same worker, fed page texts keyed by the
// projection's revision, so a re-extraction re-indexes and nothing stale answers.
let sourceIndexPromise: Promise<SourceLexicalIndex> | undefined;
const sourceIndex = (): Promise<SourceLexicalIndex> => {
  sourceIndexPromise ??= import('@caotang/retrieval/source-index').then((module) => module.createSourceLexicalIndex());
  return sourceIndexPromise;
};
self.onmessage = ({ data }: MessageEvent<unknown>) => {
  if (isSourceSearchRequest(data)) {
    void sourceIndex().then((index) => {
      try {
        for (const feed of data.index ?? []) index.indexSource(feed.sourceId, feed.units, feed.revision);
        const hits = index.search(data.sourceIds, data.sourceQuery, 8).map((hit) => ({ sourceId: hit.sourceId, ...('page' in hit ? { page: hit.page } : { block: hit.block }), from: hit.from, to: hit.to, snippet: hit.snippet }));
        self.postMessage({ id: data.id, hits } satisfies SourceSearchReply);
      } catch {
        self.postMessage({ id: data.id, hits: null } satisfies SourceSearchReply);
      }
    }, () => self.postMessage({ id: data.id, hits: null } satisfies SourceSearchReply));
    return;
  }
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
