/**
 * What a file the studio would download says when nothing was written (project-format §8, mobile.md §6.2). The two bundle
 * exports — the projects list and the open project — and the other files a host has to save for the page say the same
 * thing, so the sentences live in one place.
 */
/* lingui-set comment="What an export says when the writer cancels the save or the app cannot write the file." */

import { t } from '@lingui/core/macro';

import type { SaveOutcome } from './native-save.js';

/** What a status line shows: the sentence and how it reads. */
export interface NotSaved {
  readonly text: string;
  readonly tone: 'info' | 'error';
}

/**
 * The status line for a bundle that was not written, or `null` when it was — the caller's own sentence then says
 * where it went. Cancelling is not a failure, so it reads as a notice; a file the app could not write is an error.
 */
export function bundleNotSaved(outcome: SaveOutcome): NotSaved | null {
  if (outcome === 'cancelled') return { text: t`Nothing was saved.`, tone: 'info' };
  if (outcome === 'too-large') return { text: t`The bundle is too large for this app to save, so nothing was written.`, tone: 'error' };
  if (outcome === 'unavailable') return { text: t`The bundle could not be saved, so nothing was written. Try again.`, tone: 'error' };
  return null;
}

/** The same line for the other files a host saves for the page: a usage CSV, a trace, an activity log. */
export function fileNotSaved(outcome: SaveOutcome): NotSaved | null {
  if (outcome === 'cancelled') return { text: t`Nothing was saved.`, tone: 'info' };
  if (outcome === 'too-large') return { text: t`The file is too large for this app to save, so nothing was written.`, tone: 'error' };
  if (outcome === 'unavailable') return { text: t`The file could not be saved, so nothing was written. Try again.`, tone: 'error' };
  return null;
}
