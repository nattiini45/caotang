#!/usr/bin/env node
/**
 * The changelog and decision fragments: each pull request adds a file instead of appending to CHANGELOG.md or
 * docs/decisions.md, so two open pull requests never edit the same lines. A maintainer folds the fragments into the two logs
 * when cutting a release (CONTRIBUTING.md, Changelog and decision fragments).
 *
 *   node tools/fragments.mjs check   fails on a fragment that is misnamed or malformed
 *   node tools/fragments.mjs fold    writes every fragment into CHANGELOG.md and docs/decisions.md, then deletes the fragments
 *
 * A fragment is Markdown with a front-matter block naming where it goes, then one or more `- ` bullets:
 *
 *   changelog.d/<issue-or-slug>.md           section: Added | Changed | Deprecated | Removed | Fixed | Security | Known limits
 *   docs/decisions.d/<YYYY-MM-DD>-<slug>.md  section: <a "## " heading of docs/decisions.md> (optional; the end of the file otherwise)
 *
 * Changelog bullets go to the end of that section under "## Unreleased"; decision bullets to the end of the named section.
 * Fragments fold in file-name order, so decisions keep their date order.
 */

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

export const CHANGELOG_SECTIONS = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security', 'Known limits'];

export const LOGS = {
  changelog: { log: 'CHANGELOG.md', dir: 'changelog.d', name: /^[a-z0-9][a-z0-9-]*\.md$/, example: 'changelog.d/123-short-slug.md' },
  decisions: { log: 'docs/decisions.md', dir: 'docs/decisions.d', name: /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/, example: 'docs/decisions.d/2026-11-30-short-slug.md' },
};

const normalize = (text) => text.split('\r\n').join('\n');

/** A fragment's `section` and its bullet text, or the reasons it is malformed. */
export function parseFragment(text) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalize(text));
  if (!match) return { problems: ['it must start with a front-matter block between two "---" lines'] };
  const problems = [];
  let section;
  for (const line of match[1].split('\n')) {
    if (line.trim() === '') continue;
    const field = /^section:\s*(.+?)\s*$/.exec(line);
    if (field) section = field[1];
    else problems.push(`the front matter has an unknown line "${line}"; only "section:" is read`);
  }
  const body = match[2].trim();
  if (body === '') problems.push('it has no text after the front matter');
  else if (!body.startsWith('- ')) problems.push('its text must be one or more "- " bullets');
  return { section, body, problems };
}

/** Every fragment of one log, in fold order, with what is wrong with each. README.md explains the folder and is not one. */
export function readFragments(kind, root = ROOT) {
  const { dir, name, example } = LOGS[kind];
  const folder = join(root, dir);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((file) => file !== 'README.md')
    .sort()
    .map((file) => {
      const fragment = parseFragment(readFileSync(join(folder, file), 'utf8'));
      const problems = name.test(file) ? fragment.problems : [`its name must look like ${example}`, ...fragment.problems];
      return { ...fragment, path: `${dir}/${file}`, problems };
    });
}

/** The "## " headings of a Markdown file. */
const headings = (text) => normalize(text).split('\n').filter((line) => line.startsWith('## ')).map((line) => line.slice(3).trim());

/** Every problem with the repository's fragments, each naming its file; empty when all of them fold. */
export function fragmentProblems(root = ROOT) {
  const sections = headings(readFileSync(join(root, LOGS.decisions.log), 'utf8'));
  const problems = [];
  for (const fragment of readFragments('changelog', root)) {
    const own = [...fragment.problems];
    if (fragment.section === undefined) own.push(`it needs "section:" with one of ${CHANGELOG_SECTIONS.join(', ')}`);
    else if (!CHANGELOG_SECTIONS.includes(fragment.section)) own.push(`its section "${fragment.section}" is not one of ${CHANGELOG_SECTIONS.join(', ')}`);
    problems.push(...own.map((problem) => `${fragment.path}: ${problem}`));
  }
  for (const fragment of readFragments('decisions', root)) {
    const own = [...fragment.problems];
    if (fragment.section !== undefined && !sections.includes(fragment.section)) own.push(`its section "${fragment.section}" is not a "## " heading of docs/decisions.md`);
    problems.push(...own.map((problem) => `${fragment.path}: ${problem}`));
  }
  return problems;
}

/** Puts `block` after the last non-blank line before `end` (but not before `start`), one blank line on each side. */
function appendAt(lines, start, end, block) {
  let at = end;
  while (at > start + 1 && lines[at - 1].trim() === '') at -= 1;
  const next = lines[at];
  lines.splice(at, 0, '', ...block, ...(next !== undefined && next.trim() !== '' ? [''] : []));
}

/** The index of the next line from `from` that starts with one of `prefixes`, or `lines.length`. */
function nextHeading(lines, from, prefixes) {
  for (let at = from; at < lines.length; at += 1) if (prefixes.some((prefix) => lines[at].startsWith(prefix))) return at;
  return lines.length;
}

/** The changelog with each fragment's bullets at the end of its section under "## Unreleased", made when missing. */
export function foldChangelog(changelog, fragments) {
  const lines = normalize(changelog).split('\n');
  let unreleased = lines.indexOf('## Unreleased');
  if (unreleased < 0) {
    unreleased = nextHeading(lines, 0, ['## ']);
    lines.splice(unreleased, 0, '## Unreleased', '');
  }
  for (const { section, body } of fragments) {
    const end = nextHeading(lines, unreleased + 1, ['## ']);
    let heading = lines.slice(unreleased + 1, end).indexOf(`### ${section}`);
    if (heading < 0) {
      const after = CHANGELOG_SECTIONS.slice(CHANGELOG_SECTIONS.indexOf(section) + 1).map((name) => `### ${name}`);
      const later = lines.slice(unreleased + 1, end).findIndex((line) => after.includes(line));
      appendAt(lines, unreleased, later < 0 ? end : unreleased + 1 + later, [`### ${section}`, '', ...body.split('\n')]);
      continue;
    }
    heading += unreleased + 1;
    appendAt(lines, heading, nextHeading(lines, heading + 1, ['## ', '### ']), body.split('\n'));
  }
  return lines.join('\n');
}

/** The decisions log with each fragment's bullets at the end of its section, or of the file when it names none. */
export function foldDecisions(decisions, fragments) {
  const lines = normalize(decisions).split('\n');
  const trailing = lines.at(-1) === '' ? lines.pop() : undefined;
  for (const { section, body } of fragments) {
    const heading = section === undefined ? -1 : lines.indexOf(`## ${section}`);
    if (heading < 0) appendAt(lines, -1, lines.length, body.split('\n'));
    else appendAt(lines, heading, nextHeading(lines, heading + 1, ['## ']), body.split('\n'));
  }
  if (trailing !== undefined) lines.push(trailing);
  return lines.join('\n');
}

/** A log as it reads once its fragments are folded, for checks that look for a line wherever it currently sits. */
export function readFolded(kind, root = ROOT) {
  const log = readFileSync(join(root, LOGS[kind].log), 'utf8');
  const fragments = readFragments(kind, root);
  return kind === 'changelog' ? foldChangelog(log, fragments) : foldDecisions(log, fragments);
}

function main(argv) {
  const [command] = argv;
  if (command !== 'check' && command !== 'fold') {
    console.error('usage: node tools/fragments.mjs check | fold');
    return 2;
  }
  const problems = fragmentProblems();
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) return 1;
  if (command === 'check') return 0;
  for (const kind of ['changelog', 'decisions']) {
    const fragments = readFragments(kind);
    if (fragments.length === 0) continue;
    writeFileSync(join(ROOT, LOGS[kind].log), readFolded(kind));
    for (const fragment of fragments) rmSync(join(ROOT, fragment.path));
    console.log(`folded ${fragments.length} fragment(s) into ${LOGS[kind].log}`);
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
