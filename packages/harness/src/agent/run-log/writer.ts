/**
 * The run-log writer — agent-harness §5.1, "Write-ahead, per plan step": serialises one run's appends through the
 * `RunLogPort`, numbering and stamping each event, and records a new run's row.
 *
 * A failed write stops the log and says so once; nothing else about the run changes. The writer is the only place that
 * numbers `seq` and stamps `at`; `run-log.ts` re-exports its names.
 */

import type { RunPatch } from '@caotang/store';

import { RUN_LOG_VERSION, type RunEvent, type RunEventDraft, type RunRecord } from './events.js';
import { NOT_LOGGED_NOTICE, type RunLogPort } from './port.js';

/** Appends a run's events one after another. A failed write stops the log and says so once; nothing else about the run changes. */
export interface RunWriter {
  readonly runId: string;
  /** Whether a write failed, so the log no longer describes the run. */
  readonly broken: boolean;
  /** Numbers, stamps and stores one event or an atomic batch. True means committed; false means failed or skipped. Never rejects. */
  append(event: RunEventDraft | readonly RunEventDraft[], patch?: RunPatch): Promise<boolean>;
  /** Marks the log as no longer describing the run, for a failure that is not an append (the flush, the first write). The notice carries the cause when there is one. */
  fail(cause?: unknown): void;
}

export interface RunWriterOptions {
  readonly port: RunLogPort;
  readonly runId: string;
  /** The first sequence number: 0 for a new run, the next free one for a run that is resumed. */
  readonly nextSeq: number;
  readonly clock?: () => number;
  readonly onNotice?: (message: string) => void;
}

export function createRunWriter(options: RunWriterOptions): RunWriter {
  const clock = options.clock ?? Date.now;
  let seq = options.nextSeq;
  let broken = false;
  let queue: Promise<void> = Promise.resolve();

  const fail = (cause?: unknown): void => {
    if (broken) return;
    broken = true;
    const reason = cause === undefined ? '' : cause instanceof Error ? cause.message : String(cause);
    options.onNotice?.(reason === '' ? NOT_LOGGED_NOTICE : `${NOT_LOGGED_NOTICE} (${reason})`);
    // Best effort: a store that refused the append may take this, and the record then says why the run is not offered.
    queue = queue.then(() => options.port.update(options.runId, { cannotResume: true, updatedAt: clock() }).catch(() => undefined));
  };

  return {
    runId: options.runId,
    get broken() {
      return broken;
    },
    append(event, patch) {
      const run = queue.then(async () => {
        if (broken) return false;
        const at = clock();
        const stamped = ('t' in event ? [event] : event).map((entry) => ({ ...entry, seq: seq++, at }) as RunEvent);
        try {
          await options.port.append(options.runId, stamped, { ...patch, updatedAt: at });
          return true;
        } catch (error) {
          fail(error);
          return false;
        }
      });
      queue = run.then(() => undefined);
      return run;
    },
    fail,
  };
}

/** The record of a run that is starting. */
export function newRunRecord(runId: string, input: { readonly projectId: string; readonly intent: string; readonly now: number; readonly profileId?: string; readonly model?: string }): RunRecord {
  return {
    schema: RUN_LOG_VERSION,
    runId,
    projectId: input.projectId,
    kind: 'turn',
    intent: input.intent,
    createdAt: input.now,
    updatedAt: input.now,
    status: 'running',
    ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
    ...(input.model === undefined ? {} : { model: input.model }),
  };
}
