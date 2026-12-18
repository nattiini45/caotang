/**
 * Reading the repository's own files in a guard test.
 *
 * The repo-level guards read the source, docs and workflows the rules describe, and they all need the same root, the same
 * line-ending normalisation and the same workflow job slice. Keeping one copy here means a change to how a workflow job is
 * found, or how a Windows checkout's CRLF is folded, cannot drift between the guards.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** The repository root: the folder holding package.json, docs and .github. */
export const repoRoot = resolve(__dirname, '..', '..');

/** One repository file's text with CRLF folded to LF, so the same assertions hold on every checkout. */
export function repoFile(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8').split('\r\n').join('\n');
}

/** One repository JSON file, parsed. */
export function repoJson<T = Record<string, unknown>>(path: string): T {
  return JSON.parse(repoFile(path)) as T;
}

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

/** Text with its markup removed and its whitespace collapsed, as a reader sees it. */
export function plainText(html: string): string {
  // A character scan rather than a tag-stripping regex: everything from a '<' to the next '>' is markup, and so is a '<' left open.
  let text = '';
  let inTag = false;
  for (const char of html) {
    if (char === '<') inTag = true;
    else if (char === '>' && inTag) inTag = false;
    else if (!inTag) text += char;
  }
  return text.replace(/\s+/g, ' ').trim();
}
