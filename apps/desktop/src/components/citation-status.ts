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
} from '@caotang/sources';

import { readSourceFile, type RuntimeStore } from '@caotang/store';

/** What the panel derives about one citation against the current projection. */
export type CitationDisplay =
  | { readonly state: 'verified' }
  | { readonly state: 'missing' }
  | { readonly state: 'moved' }
  | { readonly state: 'ambiguous' }
  | { readonly state: 'drifted'; readonly nearest?: string };

interface CitationShape {
  readonly page: number;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
}

function anchorOf(citation: CitationShape): SourceAnchor {
  return {
    // Citation pages count as the reader counts them, 1-based; the ladder's addresses are the projection's
    // own 0-based page indexes, the form the shelf's annotations already store.
    address: { page: citation.page - 1 },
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

/** The citation's display state against the projection, or `missing` when there is none to check against. */
export function citationDisplayOf(citation: CitationShape, projection: ReadingProjection | undefined): CitationDisplay {
  if (projection === undefined) return { state: 'missing' };
  const result = verifyAnchor(anchorOf(citation), projection);
  if (result.status === 'verified') return { state: 'verified' };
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

interface CitationKey extends CitationShape {
  readonly sourceId: string;
}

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
): WeakMap<T, CitationDisplay> {
  // The map cannot be copied (a WeakMap), so the state is the one object wrapping it: entries are added to
  // the map itself and the wrapper is replaced, which re-renders the panel with the answers that landed.
  const [snapshot, setSnapshot] = useState<{ readonly map: WeakMap<T, CitationDisplay> }>(() => ({ map: new WeakMap() }));
  const cache = useRef(new Map<string, Promise<ReadingProjection | undefined>>());
  const generation = useRef(0);
  const seenRevisions = useRef<string | null>(null);
  // The revision key of every source's current projection: when one changes (a re-extraction), the
  // derivation re-runs for the citations of that source.
  const revisions = sources.map((source) => `${source.id}:${source.text?.sha256 ?? ''}`).join('|');
  useEffect(() => {
    // A projection moved under the citations (a re-extraction): every derivation against the old one is
    // stale, however many sources moved, so the map starts over. The byte cache needs no clearing — it is
    // keyed by the artifact path, which the re-extraction itself changes.
    const map = seenRevisions.current !== null && seenRevisions.current !== revisions ? new WeakMap<T, CitationDisplay>() : snapshot.map;
    seenRevisions.current = revisions;
    const pending = citations.filter((citation) => !map.has(citation));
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
          return [citation, citationDisplayOf(citation, projection)] as const;
        }),
      );
      if (cancelled || generation.current !== run) return;
      for (const [citation, display] of entries) map.set(citation, display);
      setSnapshot({ map });
    })();
    return () => {
      cancelled = true;
    };
    // The citation objects are stable (immutable report rows); the revision string re-runs the derivation
    // when a projection moves. snapshot.map is a dependency only so the run that adds entries settles into
    // the render it triggered; the run it re-fires finds nothing pending and returns.
  }, [session, sources, citations, revisions, snapshot.map]);
  return snapshot.map;
}
