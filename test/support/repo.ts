/**
 * Reading the repository's own files in a guard test.
 *
 * The repo-level guards read the source, docs and workflows the rules describe, and they all need the same root and the same
 * line-ending normalisation. Keeping one copy here means a change to how a Windows checkout's CRLF is folded cannot drift
 * between the guards; reading one workflow job is the separate helper in workflow.ts.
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
