/**
 * The run-log port — agent-harness §5.1: the store's side of the log (or a test double's), the options a session is
 * given to log its turns, and the one notice a writer sends when logging fails.
 *
 * The port's method signatures are the contract the store's runtime tables implement and the loop writes through;
 * `run-log/writer.ts` serialises appends through it and `run-log/memory.ts` is the in-memory implementation.
 * `run-log.ts` re-exports these names.
 */

import type { RunPatch } from '@caotang/store';

import type { RunEvent, RunRecord } from './events.js';

/** What the store (or a test double) offers the writer. Rows come back untyped: `planResume` validates them. */
export interface RunLogPort {
  create(run: RunRecord): Promise<void>;
  /** Appends the events and applies `patch` to the record in one transaction. */
  append(runId: string, events: readonly RunEvent[], patch?: RunPatch): Promise<void>;
  update(runId: string, patch: RunPatch): Promise<void>;
  /** The project's unfinished runs, or every retained run for Activity, oldest first. */
  open(projectId: string, options?: { readonly includeSettled?: boolean }): Promise<readonly RunRecord[]>;
  events(runId: string): Promise<readonly unknown[]>;
  /** Deletes the run and its events. The writes it made stay in the project. */
  discard(runId: string): Promise<void>;
  prune(projectId: string, keep: { readonly days: number; readonly count: number }): Promise<number>;
}

/** What `createAgentSession` is given to log its turns (`AgentSessionOptions.runLog`). */
export interface RunLogOptions {
  readonly port: RunLogPort;
  readonly projectId: string;
  readonly required?: () => boolean;
  /**
   * Resolves when everything the project holds in memory has reached the store. Awaited after each step and before its `step.applied`
   * is written, so an `applied` event means the write is on disk. A rejection means it could not be saved, and the run stops being
   * resumable. Absent, `applied` is written when the step has run.
   */
  readonly flush?: () => Promise<void>;
  readonly beforeWrite?: (runId: string) => Promise<void>;
  /** Told once when a write to the log fails: the run goes on, and it can no longer be resumed. */
  readonly onNotice?: (message: string) => void;
  /** Mints a run id. Default `run_` followed by a random Crockford id. */
  readonly newRunId?: () => string;
}

export const NOT_LOGGED_NOTICE =
  'The agent could not write its run log, so if this tab closes before the turn ends the run cannot be resumed. The turn itself carries on.';
