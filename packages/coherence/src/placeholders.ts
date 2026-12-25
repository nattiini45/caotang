/**
 * The declared placeholder list and the default compile sweep hook — [coherence.md §5.1](../../../docs/architecture/coherence.md),
 * [hooks.md §2](../../../docs/architecture/hooks.md).
 *
 * Every marker is declared data, matched literally (any capitals) at a word edge where it starts or ends with a letter or
 * digit. Nothing is inferred from prose and no model is asked. The Findings check `draft.placeholders` and the default
 * `export.before` hook both read this one list, so the finding and the compile block can never name different words. To
 * sweep a project for other words the writer adds a Words or phrases hook in Settings › Hooks (hooks.md §5); changing the
 * built-in list is a change to `PLACEHOLDER_MARKERS` here.
 */

import type { HookDraft } from '@caotang/bus';

/** What kind of unfinished text a marker stands for: something to confirm, a missing value, or an unfilled template field. */
export const PLACEHOLDER_KINDS = ['to-confirm', 'gap', 'template-field'] as const;
export type PlaceholderKind = (typeof PLACEHOLDER_KINDS)[number];

export interface PlaceholderMarker {
  /** Stable key, kebab-case, used in the finding's fact group. */
  readonly id: string;
  /** The literal text to look for, matched without regard to capitals. */
  readonly match: string;
  readonly kind: PlaceholderKind;
}

/**
 * The words and marks the sweep treats as placeholders, in the order a message lists them. Declared, closed data: add a
 * marker here and to the check's test fixtures together (coherence.md §5.1).
 */
export const PLACEHOLDER_MARKERS: readonly PlaceholderMarker[] = [
  { id: 'party-to-confirm', match: '[Party to confirm]', kind: 'to-confirm' },
  { id: 'ntd', match: 'NTD:', kind: 'to-confirm' },
  { id: 'todo', match: 'TODO', kind: 'to-confirm' },
  { id: 'tbd', match: 'TBD', kind: 'to-confirm' },
  { id: 'xx', match: 'XX', kind: 'gap' },
  { id: 'insert-field', match: '[insert', kind: 'template-field' },
  { id: 'blank-underline', match: '____', kind: 'template-field' },
];

export interface PlaceholderHit {
  readonly marker: PlaceholderMarker;
  /** Offset of the match in the original body text (UTF-16 units, the body projection's coordinates). */
  readonly index: number;
}

const WORD = /[\p{L}\p{N}]/u;

function escapeLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWordAt(text: string, index: number): boolean {
  const char = text[index];
  return char !== undefined && WORD.test(char);
}

/** Every occurrence of a marker in `body`: literal, any capitals, and a word edge where the literal starts or ends with a letter or digit. */
export function matchesOf(body: string, marker: PlaceholderMarker): number[] {
  const pattern = new RegExp(escapeLiteral(marker.match), 'giu');
  const needsLeft = WORD.test(marker.match.charAt(0));
  const needsRight = WORD.test(marker.match.charAt(marker.match.length - 1));
  const found: number[] = [];
  for (const match of body.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (needsLeft && isWordAt(body, index - 1)) continue;
    if (needsRight && isWordAt(body, index + marker.match.length)) continue;
    found.push(index);
  }
  return found;
}

/**
 * The default `export.before` hook: the placeholder sweep the Professional hall's starters ship (hooks.md §2). It names
 * `draft.placeholders` and blocks the compile while an open finding of warning severity or above is in the selected
 * documents; the writer overrides one compile with Compile anyway and can edit or delete the hook in Settings › Hooks.
 */
export const PLACEHOLDER_SWEEP_HOOK: Omit<HookDraft, 'id'> = {
  name: 'No placeholders before compile',
  event: 'export.before',
  matcher: { issuedBy: 'any' },
  handler: {
    kind: 'check',
    check: { kind: 'coherence', checks: ['draft.placeholders'], severityAtLeast: 'warning' },
  },
  onBlock: 'block',
  enabled: true,
};
