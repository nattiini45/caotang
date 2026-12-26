/**
 * The Overnight runs dialog's jobs as the run takes them (agent-harness §14): one job per line, and a line that begins
 * with `goal:` queues a goal instead of one instruction. A goal line is the continuity goal over the whole manuscript,
 * under the run's own limits, so the dialog can queue a goal without the full goal form.
 */
import type { DeterministicCheckId } from '@caotang/coherence';
import type { Goal, UnattendedJob, UnattendedPolicy } from '@caotang/harness';

/** What marks a line as a goal. Matched without regard to case. */
export const GOAL_LINE_PREFIX = 'goal:';

/** Why the dialog's text cannot be queued; `line` is the 1-based line the writer sees, counting blank lines. */
export type OvernightJobsProblem = 'empty' | 'goal-intent' | 'checks-off';

export type OvernightJobsResult =
  | { readonly ok: true; readonly jobs: readonly UnattendedJob[] }
  | { readonly ok: false; readonly problem: OvernightJobsProblem; readonly line: number };

/**
 * The jobs the dialog's text makes: each non-blank line is one job, in order. A line starting with `goal:` becomes a
 * goal job whose check is that every enabled continuity check is clean over the whole manuscript, with the run's limits
 * (the goal's meter is the run's shared meter, so it must carry the same limits). Any other line is an intent job.
 */
export function overnightJobs(text: string, limits: UnattendedPolicy['limits'], coherenceChecks: readonly DeterministicCheckId[]): OvernightJobsResult {
  const jobs: UnattendedJob[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === '') continue;
    const id = `job-${jobs.length + 1}`;
    if (line.toLowerCase().startsWith(GOAL_LINE_PREFIX)) {
      const intent = line.slice(GOAL_LINE_PREFIX.length).trim();
      if (intent === '') return { ok: false, problem: 'goal-intent', line: index + 1 };
      if (coherenceChecks.length === 0) return { ok: false, problem: 'checks-off', line: index + 1 };
      const goal: Goal = {
        id,
        intent,
        checks: [{ kind: 'coherence.clean', scope: { mode: 'full' }, checks: [...coherenceChecks] }],
        limits: { ...limits },
      };
      jobs.push({ kind: 'goal', id, goal });
    } else {
      jobs.push({ kind: 'intent', id, intent: line });
    }
  }
  if (jobs.length === 0) return { ok: false, problem: 'empty', line: 1 };
  return { ok: true, jobs };
}
