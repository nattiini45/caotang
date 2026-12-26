/** Staged source bytes and extraction — sources-and-evidence.md §2.4. The host holds what the writer chose; a command names only the token. */

import type { ReadingProjection } from '@caotang/sources';
import { createAssetStaging, StagingError } from './asset-staging.js';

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
  /** The kind the host read the bytes as; the command writes it to the record and names the artifact after it. */
  readonly kind: 'pdf' | 'html' | 'epub' | 'rtf' | 'text' | 'docx' | 'odt';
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

/** Memory source staging, scoped the same way picture staging is so one project's token cannot import into another. */
export function createMemorySourceStaging(scope?: string): SourceStaging {
  const bytes = createAssetStaging(scope);
  const extractions = new Map<string, StagedSourceExtraction>();
  const kinds = new Map<string, StagedSource['kind']>();
  const held = new Map<string, readonly string[]>();
  return {
    stage(source) {
      const token = bytes.stage(source.bytes);
      extractions.set(token, structuredClone(source.extraction));
      kinds.set(token, source.kind);
      return token;
    },
    reserve(ids, asking) {
      try {
        const reservation = bytes.reserve(ids, asking);
        held.set(reservation.id, [...ids]);
        return {
          id: reservation.id,
          items: reservation.items.map((item) => {
            const extraction = extractions.get(item.stagingId);
            if (extraction === undefined) throw new SourceStagingError('unknown', item.stagingId);
            const kind = kinds.get(item.stagingId);
            if (kind === undefined) throw new SourceStagingError('unknown', item.stagingId);
            return { stagingId: item.stagingId, source: { bytes: item.bytes, kind, extraction } };
          }),
          isCancelled: () => reservation.isCancelled(),
        };
      } catch (error) {
        if (error instanceof StagingError) throw new SourceStagingError(error.reason, error.stagingId);
        throw error;
      }
    },
    commit(reservationId) {
      bytes.commit(reservationId);
      for (const id of held.get(reservationId) ?? []) { extractions.delete(id); kinds.delete(id); }
      held.delete(reservationId);
    },
    release(reservationId) {
      bytes.release(reservationId);
      held.delete(reservationId);
    },
    discard(ids) {
      bytes.discard(ids);
      for (const id of ids) { extractions.delete(id); kinds.delete(id); }
    },
    cancel(ids) {
      bytes.cancel(ids);
    },
  };
}
