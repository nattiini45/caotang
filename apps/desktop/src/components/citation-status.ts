/**
 * The render-time re-verification of a report's citations (sources-and-evidence.md §5.2). The records a turn's
 * report carries are immutable — the session log is append-only — so whether a citation still verifies is
 * derived when the panel renders it, against the projection the shelf currently holds. A projection that is
 * not there answers `missing` (a machine without the file, a deleted source); one whose text no longer
 * carries the quote at its recorded span answers `drifted`, `moved` or `ambiguous` as the §3.2 ladder reads
 * it. The records themselves are never rewritten: the display state is a derivation, not a mutation.
 *
 * The nearest match a drifted display carries is the ladder's best similar candidate's text, so the writer
 * sees the difference beside the stored quote rather than an assertion of it.
 */

import { useEffect, useRef, useState } from 'react';

import {
  joined,
  projectionLines,
  sourceProjectionArtifactPath,
  validProjection,
  verifyAnchor,
  type ReadingProjection,
  type SourceAnchor,
  type SourceAnnotation,
} from '@caotang/sources';

import { readSourceFile, type RuntimeStore } from '@caotang/store';

/** What the panel derives about one citation against the current projection. */
export type CitationDisplay =
  | { readonly state: 'verified'; readonly resolved?: ResolvedSpan }
  | { readonly state: 'missing' }
  | { readonly state: 'moved' }
  | { readonly state: 'ambiguous' }
  | { readonly state: 'drifted'; readonly nearest?: string };

/** Where a citation the writer settled actually sits (§5.3): the passage the choice annotation verified at, as its page (1-based) or block id. */
export type ResolvedSpan = ({ readonly page: number } | { readonly block: string }) & {
  readonly start: number;
  readonly end: number;
};

type CitationShape = {
  readonly start: number;
  readonly end: number;
  readonly quote: string;
} & ({ readonly page: number } | { readonly block: string });

function anchorOf(citation: CitationShape): SourceAnchor {
  return {
    // Citation pages count as the reader counts them, 1-based; the ladder's addresses are the projection's
    // own 0-based page indexes, the form the shelf's annotations already store. A block citation already
    // carries the block id the anchor addresses.
    address: 'page' in citation ? { page: citation.page - 1 } : { block: citation.block },
    from: citation.start,
    to: citation.end,
    exact: citation.quote,
    prefix: '',
    suffix: '',
    // The citation record carries no hashes: the check is against the projection as it is now,
    // so the anchor's hashes are never consulted (no sourceSha is passed to the ladder).
    sourceSha: '',
    textSha: '',
  };
}

/**
 * The writer's settlement of a quote to a passage (§5.3): a citation-kind annotation of the same source whose
 * stored text is exactly this citation's quote and whose anchor verifies exactly against the projection as it
 * is now. The first one in shelf order answers; one that no longer verifies settles nothing.
 */
export function resolutionOf(quote: string, sourceId: string, annotations: readonly SourceAnnotation[], projection: ReadingProjection): ResolvedSpan | undefined {
  for (const annotation of annotations) {
    if (annotation.kind !== 'citation' || annotation.sourceId !== sourceId || annotation.anchor.exact !== quote) continue;
    const check = verifyAnchor(annotation.anchor, projection);
    if (check.status !== 'verified' || check.anchor === undefined) continue;
    const address = check.anchor.address;
    return 'page' in address
      ? { page: address.page + 1, start: check.anchor.from, end: check.anchor.to }
      : { block: address.block, start: check.anchor.from, end: check.anchor.to };
  }
  return undefined;
}

/** The citation's display state against the projection, or `missing` when there is none to check against. */
export function citationDisplayOf(citation: CitationShape & { readonly sourceId: string }, projection: ReadingProjection | undefined, annotations: readonly SourceAnnotation[] = []): CitationDisplay {
  if (projection === undefined) return { state: 'missing' };
  const result = verifyAnchor(anchorOf(citation), projection);
  if (result.status === 'verified') return { state: 'verified' };
  const resolved = resolutionOf(citation.quote, citation.sourceId, annotations, projection);
  if (resolved !== undefined) return { state: 'verified', resolved };
  if (result.status === 'missing') return { state: 'missing' };
  if (result.status === 'moved') return { state: 'moved' };
  if (result.status === 'ambiguous') return { state: 'ambiguous' };
  const best = result.candidates?.[0];
  if (best === undefined) return { state: 'drifted' };
  const lines = projectionLines(projection, best.address);
  const nearest = lines === undefined ? undefined : joined(lines).slice(best.from, best.to);
  return nearest === undefined || nearest === '' ? { state: 'drifted' } : { state: 'drifted', nearest };
}

interface SessionLike {
  readonly runtimeStore: () => RuntimeStore;
  readonly projectId: string;
}

interface SourceLike {
  readonly id: string;
  readonly text?: { readonly sha256?: string } | undefined;
  readonly file?: unknown;
}

type CitationKey = CitationShape & {
  readonly sourceId: string;
};

/**
 * Derives the display state of every citation the panel shows, keyed by the citation record object itself.
 * The derivation is cached per source-and-projection-revision: a re-extraction names its new projection in
 * the record, so the key changes and the citation is checked afresh, while an untouched projection is read
 * once no matter how many turns cite it. Records the effect has not answered yet are simply absent — the
 * chip renders unmarked until the check lands, exactly as it renders before any source changed.
 */
export function useCitationStatuses<T extends CitationKey>(
  session: SessionLike,
  sources: readonly SourceLike[],
  citations: readonly T[],
  annotations: readonly SourceAnnotation[] = [],
): WeakMap<T, CitationDisplay> {
  // The map cannot be copied (a WeakMap), so the state is the one object wrapping it: entries are added to
  // the map itself and the wrapper is replaced, which re-renders the panel with the answers that landed.
  const [snapshot, setSnapshot] = useState<{ readonly map: WeakMap<T, CitationDisplay> }>(() => ({ map: new WeakMap() }));
  const cache = useRef(new Map<string, Promise<ReadingProjection | undefined>>());
  const generation = useRef(0);
  // The revisions each citation's display was derived under. Entries are never reset: a projection that moved
  // or a settlement that landed leaves the old display in place but stale-tagged, so the next run re-derives it —
  // a reset, by contrast, could be lost entirely when a re-render cancelled the one run carrying the fresh map.
  const tags = useRef(new WeakMap<T, string>());
  // The revision key of every source's current projection: when one changes (a re-extraction), the
  // derivation re-runs for the citations of that source.
  // The revision covers the citation-kind annotations too: a settled choice (or its undo) re-derives the
  // citations of its source exactly as a re-extraction does.
  const revisions = `${sources.map((source) => `${source.id}:${source.text?.sha256 ?? ''}`).join('|')}#${annotations.filter((annotation) => annotation.kind === 'citation').map((annotation) => `${annotation.id}@${annotation.updatedAt}`).join(',')}`;
  useEffect(() => {
    const map = snapshot.map;
    const pending = citations.filter((citation) => !map.has(citation) || tags.current.get(citation) !== revisions);
    if (pending.length === 0) return;
    const run = generation.current + 1;
    generation.current = run;
    let cancelled = false;
    void (async () => {
      const store = session.runtimeStore();
      const entries: readonly (readonly [T, CitationDisplay])[] = await Promise.all(
        pending.map(async (citation) => {
          const source = sources.find((candidate) => candidate.id === citation.sourceId);
          if (source === undefined) return [citation, { state: 'missing' } as CitationDisplay] as const;
          const path = sourceProjectionArtifactPath(source as Parameters<typeof sourceProjectionArtifactPath>[0]);
          const key = `${citation.sourceId}:${path}`;
          let reading = cache.current.get(key);
          if (reading === undefined) {
            reading = (async () => {
              const bytes = await readSourceFile(store, session.projectId, path);
              if (bytes === undefined) return undefined;
              try {
                const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
                return validProjection(parsed) ? parsed : undefined;
              } catch {
                return undefined;
              }
            })();
            cache.current.set(key, reading);
          }
          const projection = await reading;
          return [citation, citationDisplayOf(citation, projection, annotations)] as const;
        }),
      );
      if (cancelled || generation.current !== run) return;
      for (const [citation, display] of entries) {
        map.set(citation, display);
        tags.current.set(citation, revisions);
      }
      setSnapshot({ map });
    })();
    return () => {
      cancelled = true;
    };
    // The citation objects are stable (immutable report rows); the revision string re-runs the derivation
    // when a projection moves. snapshot.map is a dependency only so the run that adds entries settles into
    // the render it triggered; the run it re-fires finds nothing pending and returns.
  }, [session, sources, citations, annotations, revisions, snapshot.map]);
  return snapshot.map;
}
