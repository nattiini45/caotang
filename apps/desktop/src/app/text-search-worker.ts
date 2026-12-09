import { err, refusal } from '@caotang/bus';
import { t } from '@lingui/core/macro';
import { codexSearchable, searchCandidates, type SearchState, type UnitField } from '@caotang/retrieval';
import type { AsyncToolPort } from '@caotang/harness';
import type { SourceSearchHitWire, SourceSearchReply, TextSearchReply, TextSearchRequest } from './text-search-protocol.js';
import { textSearchWorkerUrl } from './text-search-worker-url.js';

export interface SourceSearchWorker {
  readonly port: AsyncToolPort;
  /** Search the worker's source index (sources-and-evidence.md §7): the caller resolves each source's current revision cheaply and its pages only when the worker has not indexed that revision yet. `null` is the unavailable answer, never an empty result. */
  readonly searchSources: (
    sourceIds: readonly string[],
    query: string,
    resolve: {
      readonly revisionOf: (sourceId: string) => string | undefined;
      readonly unitsOf: (sourceId: string) => Promise<readonly { readonly address: { readonly page: number } | { readonly block: string }; readonly text: string }[] | undefined>;
    },
    signal?: AbortSignal,
  ) => Promise<readonly SourceSearchHitWire[] | null>;
  dispose(): void;
}

export function createTextSearchWorker(): SourceSearchWorker {
  let worker: Worker | undefined;
  let closed = false;
  let nextId = 0;
  const pending = new Map<number, (result: NonNullable<TextSearchReply['result']>) => void>();
  type SourceFeed = { readonly sourceId: string; readonly revision: string; readonly units: readonly { readonly address: { readonly page: number } | { readonly block: string }; readonly text: string }[] };
  const pendingSources = new Map<number, (hits: readonly SourceSearchHitWire[] | null) => void>();
  // The feeds each pending request carries, so a revision counts as shipped only when its question is answered
  // — a null reply (a transient indexing failure) leaves the feed unsent, and the retry sends it again.
  const pendingFeeds = new Map<number, readonly SourceFeed[]>();
  // What this worker instance has been given, keyed by source id: a stale worker after a failure is dropped with the instance.
  const shipped = new Map<string, string>();
  const unavailable = () => err(refusal('io-error', t`Local passage search is unavailable. Nothing was written.`, { target: 'text.search', correctiveHint: t`Retry the search, or reopen the project in a browser with worker support.` }));
  const terminate = () => {
    if (worker === undefined) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
    worker = undefined;
    // The index dies with the worker it was built in: a replacement knows nothing, so every revision is unsent again.
    shipped.clear();
  };
  const fail = () => {
    terminate();
    for (const finish of [...pending.values()]) finish(unavailable());
    for (const finish of [...pendingSources.values()]) finish(null);
    pendingFeeds.clear();
  };
  const port: AsyncToolPort = (params, context) => {
    if (closed || context.signal?.aborted) return Promise.resolve(unavailable());
    try {
      if (worker === undefined) {
        worker = new Worker(new URL(textSearchWorkerUrl, import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }: MessageEvent<TextSearchReply | SourceSearchReply>) => {
          if ('hits' in data) {
            pendingSources.get(data.id)?.(data.hits);
            return;
          }
          if (data.result === null) { fail(); return; }
          pending.get(data.id)?.(data.result);
        };
        worker.onerror = fail;
        worker.onmessageerror = fail;
      }
    } catch {
      return Promise.resolve(unavailable());
    }
    return new Promise((resolve) => {
      const id = ++nextId;
      const finish = (result: NonNullable<TextSearchReply['result']>) => {
        pending.delete(id);
        context.signal?.removeEventListener('abort', abort);
        resolve(result);
      };
      const abort = () => {
        finish(unavailable());
        if (pending.size === 0 && pendingSources.size === 0) terminate();
      };
      pending.set(id, finish);
      context.signal?.addEventListener('abort', abort, { once: true });
      const { project, tree, codex } = context.state.manifest;
      try {
        const eligible = new Set(searchCandidates(context.state, { fields: params['fields'] as readonly UnitField[] | undefined, scope: params['scope'] as readonly string[] | undefined, excludeAfter: params['excludeAfter'] as string | undefined, excluded: context.withheld }).eligible.map((node) => node.id));
        const documents: SearchState['documents'] = new Map();
        for (const nodeId of eligible) {
          const document = context.state.documents.get(nodeId);
          if (document !== undefined) documents.set(nodeId, document);
        }
        const snapshot: SearchState = { manifest: {
          project: { language: project.language },
          tree: tree.map((node) => ({ id: node.id, parentId: node.parentId, type: node.type, title: node.title, order: node.order, synopsis: eligible.has(node.id) ? node.synopsis : '', notes: eligible.has(node.id) ? node.notes : '' })),
          codex: codex?.filter((entry) => codexSearchable(entry, context.withheld)).map((entry) => ({ id: entry.id, name: entry.name, aliases: entry.aliases, description: entry.description, includePolicy: entry.includePolicy })),
        }, documents };
        worker!.postMessage({ id, state: snapshot, params, withheld: context.withheld } satisfies TextSearchRequest);
      } catch {
        fail();
      }
    });
  };
  const searchSources: SourceSearchWorker['searchSources'] = async (sourceIds, query, resolve, signal) => {
    if (closed || signal?.aborted) return null;
    const index: SourceFeed[] = [];
    const revisions = new Map<string, string>();
    for (const sourceId of sourceIds) {
      const revision = resolve.revisionOf(sourceId);
      if (revision === undefined) return null;
      revisions.set(sourceId, revision);
    }
    for (const [sourceId, revision] of revisions) {
      if (shipped.get(sourceId) === revision) continue;
      const units = await resolve.unitsOf(sourceId);
      if (units === undefined) return null;
      index.push({ sourceId, revision, units });
    }
    if (closed || signal?.aborted) return null;
    try {
      if (worker === undefined) {
        worker = new Worker(new URL(textSearchWorkerUrl, import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }: MessageEvent<TextSearchReply | SourceSearchReply>) => {
          if ('hits' in data) {
            pendingSources.get(data.id)?.(data.hits);
            return;
          }
          if (data.result === null) { fail(); return; }
          pending.get(data.id)?.(data.result);
        };
        worker.onerror = fail;
        worker.onmessageerror = fail;
      }
    } catch {
      return null;
    }
    return new Promise((resolvePromise) => {
      const id = ++nextId;
      const finish = (hits: readonly SourceSearchHitWire[] | null) => {
        pendingSources.delete(id);
        const feeds = pendingFeeds.get(id) ?? [];
        pendingFeeds.delete(id);
        if (hits !== null) for (const feed of feeds) shipped.set(feed.sourceId, feed.revision);
        signal?.removeEventListener('abort', abort);
        resolvePromise(hits);
      };
      const abort = () => {
        finish(null);
        if (pending.size === 0 && pendingSources.size === 0) terminate();
      };
      pendingSources.set(id, finish);
      pendingFeeds.set(id, index);
      signal?.addEventListener('abort', abort, { once: true });
      try {
        // postMessage ordering is the freshness proof: the index feeds reach the worker before the query that needs them.
        worker!.postMessage({ id, sourceQuery: query, sourceIds, index });
      } catch {
        finish(null);
      }
    });
  };
  return { port, searchSources, dispose: () => { closed = true; fail(); } };
}
