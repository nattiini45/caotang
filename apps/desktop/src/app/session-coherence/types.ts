/**
 * The findings owner's shapes (coherence.md §3, §5–§8): the folder-write error, the write port, what the writer chose for a
 * scan, what the Findings tab reads about the file, and the host the findings read of their session. Part of the session's
 * findings (session-coherence.ts); the class lives in findings.ts and the mention counter in detector.ts.
 */
import type { CoherenceFile, DeterministicCheckId, ScopeSpec } from '@caotang/coherence';
import type { Harness } from '@caotang/harness';
import type { ProjectState } from '@caotang/store';
import type { DirectoryHandleLike } from '../fs-access.js';
import type { HarnessWorkerHandle } from '../../workers/harness-worker-port.js';

/** The folder's copy of the findings file was not written, while the browser's was (`CoherencePort.save`). The message says why, in words. */
export class CoherenceFolderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CoherenceFolderError';
  }
}

/**
 * Where a session's coherence file is written (coherence.md §3): the browser's copy, and the open folder's when one is
 * attached. `save` receives the file as it is when the save runs, so a save never writes an older state than the latest.
 */
export interface CoherencePort {
  storedText?(): string | null;
  restored?(text: string): Promise<void>;
  /** Saves `file` in the browser and in the attached folder. Throws a `CoherenceFolderError` when only the folder's copy was not written. */
  save(file: CoherenceFile): Promise<void>;
  /**
   * Makes an open folder a place the file is saved to from now on, and writes `file` into it now. The folder's own copy is read
   * first, and a copy that cannot be read is not written over: the call fails with the file named, and no folder is attached.
   */
  attachFolder(root: DirectoryHandleLike, file: CoherenceFile): Promise<void>;
}

/** What the writer chose for one scan on the Findings tab (coherence.md §6.2, §8): the scope and the checks. Both default. */
export interface ScanOptions {
  /** The writer agreed to a scope over the document guard, in the card (coherence.md §6.2). */
  readonly approvedLargeScope: boolean;
  /** Absent means the whole manuscript, as the scan has always run. */
  readonly scope?: ScopeSpec;
  /** Absent means every deterministic check. An empty list runs none, and the tab says so before it asks. */
  readonly checks?: readonly DeterministicCheckId[];
  /**
   * The documents a read rule keeps from the agent (`harness.withheld`), for a scan the agent's rules govern: they are left out like archived
   * ones and their dialogue is not read, so no finding quotes them. The writer's own scan on the Findings tab passes none.
   */
  readonly withheld?: ReadonlySet<string>;
}

/** What the findings tab says about the coherence file: whether it is attached and writable, what the load noticed, and
 * why the last save did not reach the browser or the folder. */
export interface CoherenceStatus {
  readonly attached: boolean;
  readonly writable: boolean;
  readonly notices: readonly string[];
  readonly saveFailure: string | null;
  readonly canRetrySave: boolean;
}

/** What the findings read of their session. */
export interface FindingsHost {
  readonly state: ProjectState;
  /** Whether a stale write stopped the session: it then writes nothing, the findings included (persistence.ts). */
  stopped(): boolean;
  /** The held file changed: save it and re-render, as after a command. */
  changed(): void;
  bump(): void;
  /** The agent's harness, once loaded: a scan the agent's read rules govern checks them again before it publishes. */
  harness(): Harness | undefined;
  /** Whether a model review is running, which a scan waits for. */
  reviewRunning(): boolean;
  worker(): HarnessWorkerHandle;
  /** A shelf artifact's bytes from the project's runtime store, or undefined when the store does not hold it (the reading projections). */
  readSourceArtifact(path: string): Promise<Uint8Array | undefined>;
}
