/** The sentences the review bar, the turn card and the reload notice say (editor-engine §15). Words only, so any view may import them. */
/* lingui-set comment="Review-bar sentences. Interpolated values: count and noun are the suggestion count and its plural phrase." */

import { plural, t } from '@lingui/core/macro';

import type { AgentEditOutcome } from '@caotang/editor';

/** How many suggestions wait, as the review bar and the turn card say it. */
export function pendingLabel(count: number): string {
  return plural(count, { one: '# suggestion pending review', other: '# suggestions pending review' });
}

/** The sentence the notice says (editor-engine §15). */
export function pendingNotice(count: number): string {
  const noun = plural(count, { one: '# suggestion', other: '# suggestions' });
  return count === 1
    ? t`${noun} from the last agent turn was kept as written on reload — ‘Restore to before this turn’ is on that turn’s card in the agent panel.`
    : t`${noun} from the last agent turn were kept as written on reload — ‘Restore to before this turn’ is on that turn’s card in the agent panel.`;
}

/** What a resolution that settled nothing says (editor-engine §15). The marks are still there, and these are the ways back. */
export const unresolvedNotice = (): string =>
  t`That change could not be resolved. Ctrl+Z still undoes what you did here, and ‘Restore to before this turn’ is on that turn’s card in the agent panel.`;

/** What opening a document's review could not place in its body says: the suggestions and the comments that are not in the review now on screen. */
function droppedSuggestions(count: number): string {
  const noun = plural(count, { one: '# suggestion', other: '# suggestions' });
  return count === 1
    ? t`${noun} of this scene’s review no longer fits its text and was left out.`
    : t`${noun} of this scene’s review no longer fit its text and were left out.`;
}

/** The same sentence for the comments whose passage could not be placed. */
function droppedComments(count: number): string {
  const noun = plural(count, { one: '# comment', other: '# comments' });
  return count === 1
    ? t`${noun} of this scene’s review could not be placed in its text and was left out.`
    : t`${noun} of this scene’s review could not be placed in its text and were left out.`;
}

/**
 * What the pane says when opening a document's review left part of the entry out, because it no longer fits the body the document holds
 * (review.md §5). The body itself was not touched.
 */
export function droppedNotice(suggestions: number, comments: number): string {
  const parts: string[] = [];
  if (suggestions > 0) parts.push(droppedSuggestions(suggestions));
  if (comments > 0) parts.push(droppedComments(comments));
  return [...parts, t`The scene’s text is unchanged.`].join(' ');
}

/**
 * What to tell the writer when an agent edit replaced the text instead of being marked, or `null` when no notice is owed: `off` (the
 * editor was not in review mode) and `superseded` (the newer load reports itself) stay silent (editor-engine §15).
 */
export function landingNotice(outcome: AgentEditOutcome): string | null {
  if (outcome.landed !== 'replaced') return null;
  switch (outcome.reason) {
    case 'off':
    case 'superseded':
      return null;
    // A stored review's sentence is the pane's own (ReviewSide.tsx, `reportLanding`), which answers this reason before it asks here.
    case 'review':
      return null;
    case 'unsaved':
      return t`The agent’s edit replaced the text instead of marking it, because this scene had typing that was not saved yet.`;
    case 'no-layer':
      return t`The review marks could not be loaded, so the agent’s edit replaced the text. Try again after reloading Caotang.`;
    case 'diff':
    case 'mismatch':
      return t`The agent’s edit could not be marked for review, so it replaced the text. Nothing was lost: ‘Restore to before this turn’ is on that turn’s card in the agent panel.`;
  }
}
