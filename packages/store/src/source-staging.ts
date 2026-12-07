/** Staged source bytes and extraction — sources-and-evidence.md §2.4. The host holds what the writer chose; a command names only the token. */

import type { ReadingProjection } from '@caotang/sources';
import { newId } from '@caotang/ids';
import { assetStagingMachine, type AssetStagingState } from './asset-staging.js';

export interface StagedSourceMetadata {
  readonly title?: string;
  readonly authors?: readonly string[];
  readonly year?: number;
}

export interface StagedSourceExtraction {
  readonly projection: ReadingProjection;
  readonly metadata: StagedSourceMetadata;
  readonly scan: boolean;
}

export interface StagedSource {
  readonly bytes: Uint8Array;
  readonly extraction: StagedSourceExtraction;
}

export interface SourceReservation {
  readonly id: string;
  readonly items: readonly { readonly stagingId: string; readonly source: StagedSource }[];
  isCancelled(): boolean;
}

/** Retryable source staging: a failed or cancelled write releases its bytes for the writer's retry. */
export interface SourceStaging {
  stage(source: StagedSource): string;
  reserve(ids: readonly string[], scope?: string): SourceReservation;
  commit(reservationId: string): void;
  release(reservationId: string): void;
  discard(ids: readonly string[]): void;
  cancel(ids: readonly string[]): void;
}

export class SourceStagingError extends Error {
  override readonly name = 'SourceStagingError';
  constructor(readonly reason: 'unknown' | 'reserved' | 'scope', readonly stagingId: string) {
    super(`the staged source ${stagingId} is ${reason === 'unknown' ? 'not held' : reason === 'reserved' ? 'already being imported' : 'held for another project'}`);
  }
}

const cancelled = (state: AssetStagingState): boolean => state.kind.includes('cancelled');

const copySource = (source: StagedSource): StagedSource => ({
  bytes: source.bytes.slice(),
  extraction: {
    projection: structuredClone(source.extraction.projection),
    metadata: structuredClone(source.extraction.metadata),
    scan: source.extraction.scan,
  },
});

interface Held {
  readonly source: StagedSource;
  readonly scope: string | undefined;
  state: AssetStagingState;
}

/** Memory source staging, scoped the same way picture staging is so one project's token cannot import into another. */
export function createMemorySourceStaging(scope?: string): SourceStaging {
  const held = new Map<string, Held>();
  const reservations = new Map<string, readonly string[]>();
  return {
    stage(source) {
      const token = `stg_${newId('c').slice(2)}`;
      held.set(token, { source: copySource(source), scope, state: { kind: 'staged' } });
      return token;
    },
    reserve(ids, asking = scope) {
      const entries: { id: string; entry: Held }[] = [];
      for (const id of ids) {
        const entry = held.get(id);
        if (entry === undefined) throw new SourceStagingError('unknown', id);
        if ((entry.state.kind !== 'staged' && entry.state.kind !== 'staged-cancelled') || entries.some((other) => other.id === id)) throw new SourceStagingError('reserved', id);
        if (asking !== undefined && entry.scope !== undefined && entry.scope !== asking) throw new SourceStagingError('scope', id);
        entries.push({ id, entry });
      }
      const reservationId = `rsv_${newId('c').slice(2)}`;
      for (const { entry } of entries) entry.state = assetStagingMachine.step(entry.state, { type: 'reserve', reservationId });
      reservations.set(reservationId, [...ids]);
      return {
        id: reservationId,
        items: entries.map(({ id, entry }) => ({ stagingId: id, source: entry.source })),
        isCancelled: () => entries.some(({ entry }) => cancelled(entry.state)),
      };
    },
    commit(reservationId) {
      for (const id of reservations.get(reservationId) ?? []) {
        const entry = held.get(id);
        if (entry === undefined) continue;
        entry.state = assetStagingMachine.step(entry.state, { type: 'commit', reservationId });
        if (entry.state.kind === 'removed' || entry.state.kind === 'removed-cancelled') held.delete(id);
      }
      reservations.delete(reservationId);
    },
    release(reservationId) {
      for (const id of reservations.get(reservationId) ?? []) {
        const entry = held.get(id);
        if (entry !== undefined) entry.state = assetStagingMachine.step(entry.state, { type: 'release', reservationId });
      }
      reservations.delete(reservationId);
    },
    discard(ids) {
      for (const id of ids) {
        const entry = held.get(id);
        if (entry !== undefined) entry.state = assetStagingMachine.step(entry.state, { type: 'discard' });
        held.delete(id);
      }
    },
    cancel(ids) {
      for (const id of ids) {
        const entry = held.get(id);
        if (entry !== undefined) entry.state = assetStagingMachine.step(entry.state, { type: 'cancel' });
      }
    },
  };
}
