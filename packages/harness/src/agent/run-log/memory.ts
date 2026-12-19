/**
 * The in-memory run-log port — agent-harness §5.1: a `RunLogPort` over maps, for a test or an eval, with the same
 * all-or-nothing append and the same run-status transition check the store keeps.
 *
 * `dump` hands back every stored event as JSON text so a test can grep the log for a secret; `failNextAppend` makes
 * the next append reject, as a full or failing store does. `run-log.ts` re-exports both names.
 */

import { assertRunStatusTransition } from '@caotang/store';

import type { RunEvent, RunRecord } from './events.js';
import type { RunLogPort } from './port.js';

/** A port over maps, for a test or an eval: the same contract the store keeps, with the same all-or-nothing append. */
export interface MemoryRunLog extends RunLogPort {
  /** Every stored event of every run, as JSON text, for a test that greps the log for a secret. */
  dump(): string;
  /** The next `append` rejects, as a full or failing store does. */
  failNextAppend(): void;
}

export function createMemoryRunLog(): MemoryRunLog {
  const runs = new Map<string, RunRecord>();
  const events = new Map<string, RunEvent[]>();
  let failing = false;
  return {
    async create(run) {
      if (runs.has(run.runId)) throw new Error(`run ${run.runId} exists`);
      runs.set(run.runId, structuredClone(run));
      events.set(run.runId, []);
    },
    async append(runId, batch, patch = {}) {
      if (failing) {
        failing = false;
        throw new Error('the store refused the append');
      }
      const run = runs.get(runId);
      const held = events.get(runId);
      if (run === undefined || held === undefined) throw new Error(`no run ${runId}`);
      if (patch.status !== undefined) assertRunStatusTransition(runId, run.status, patch.status);
      const taken = new Set(held.map((event) => event.seq));
      for (const event of batch) {
        if (taken.has(event.seq)) throw new Error('a sequence number is taken');
        taken.add(event.seq);
      }
      held.push(...structuredClone([...batch]));
      runs.set(runId, { ...run, ...patch });
    },
    async update(runId, patch) {
      const run = runs.get(runId);
      if (run === undefined) throw new Error(`no run ${runId}`);
      if (patch.status !== undefined) assertRunStatusTransition(runId, run.status, patch.status);
      runs.set(runId, { ...run, ...patch });
    },
    async open(projectId, options = {}) {
      return [...runs.values()].filter((run) => run.projectId === projectId && (options.includeSettled === true || run.status === 'running' || run.status === 'awaiting-approval' || run.status === 'interrupted'));
    },
    async events(runId) {
      return structuredClone([...(events.get(runId) ?? [])].sort((a, b) => a.seq - b.seq));
    },
    async discard(runId) {
      runs.delete(runId);
      events.delete(runId);
    },
    async prune() {
      return 0;
    },
    dump: () => JSON.stringify([...events.values()]),
    failNextAppend() {
      failing = true;
    },
  };
}
