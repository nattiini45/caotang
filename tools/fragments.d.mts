/** Types for tools/fragments.mjs, so the repository tests can import it. */

export type LogKind = 'changelog' | 'decisions';

export const CHANGELOG_SECTIONS: readonly string[];

export const LOGS: Record<LogKind, { readonly log: string; readonly dir: string; readonly name: RegExp; readonly example: string }>;

export interface Fragment {
  readonly section?: string;
  readonly body?: string;
  readonly problems: string[];
}

/** A fragment's `section` and its bullet text, or the reasons it is malformed. */
export function parseFragment(text: string): Fragment;

/** Every fragment of one log, in fold order, with what is wrong with each. */
export function readFragments(kind: LogKind, root?: string): Array<Fragment & { readonly path: string }>;

/** Every problem with the repository's fragments, each naming its file; empty when all of them fold. */
export function fragmentProblems(root?: string): string[];

/** The changelog with each fragment's bullets at the end of its section under "## Unreleased". */
export function foldChangelog(changelog: string, fragments: ReadonlyArray<{ readonly section?: string; readonly body?: string }>): string;

/** The decisions log with each fragment's bullets at the end of its section, or of the file when it names none. */
export function foldDecisions(decisions: string, fragments: ReadonlyArray<{ readonly section?: string; readonly body?: string }>): string;

/** A log as it reads once its fragments are folded. */
export function readFolded(kind: LogKind, root?: string): string;
