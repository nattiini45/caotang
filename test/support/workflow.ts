/**
 * Reading one job out of a GitHub Actions workflow in a guard test.
 *
 * The ci-gate, release and code-signing guards all assert on a named job's block. Keeping one slice here means a change to
 * how a top-level job is found cannot drift between the guards.
 */

/** The text of one top-level job of a GitHub Actions workflow, from its `  id:` line to the next job (or the end). */
export function jobBlock(workflow: string, id: string): string {
  const jobsStart = workflow.indexOf('\njobs:\n');
  if (jobsStart < 0) throw new Error('workflow has no jobs block');
  const jobs = workflow.slice(jobsStart);
  const start = new RegExp(`^ {2}${id}:\\s*$`, 'm').exec(jobs);
  if (!start) throw new Error(`workflow has no top-level ${id} job`);
  const from = start.index + start[0].length;
  const next = /^ {2}[A-Za-z0-9_-]+:\s*$/m.exec(jobs.slice(from));
  return jobs.slice(start.index, next ? from + next.index : jobs.length);
}
