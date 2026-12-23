/**
 * Twee 3 import — [dialogue-narrative.md §4 (Import)](../../../docs/architecture/dialogue-narrative.md).
 *
 * A Twee file or published Twine HTML file is a container of passages; some link and macro syntax inside them
 * belongs to the story format that `StoryData` names. The shared `[[…]]` link syntax becomes Ink choices for
 * every format. SugarCube 2, Harlowe, Chapbook and Snowman logic is stripped by its own rules and counted;
 * a format the reader does not know keeps its own logic in the text rather than guessing.
 *
 * One story is one container whose Ink body holds one knot per passage. This is a plan, not a write: the
 * report is shown before the writer confirms, and `dialogue.importInk` writes the container.
 *
 * This file is the import's surface: its types and the report's sentences. The Twee container is read in
 * `twee-read.ts`, Twine HTML in `twine-html.ts`, each format's logic stripped in `twee-formats.ts`, and the
 * story planned as Ink in `twee-plan.ts`.
 */

import type { ImportedContainer } from './import-ink.js';

export { readTwineImport, TWINE_LIMITS } from './twine-html.js';
export { planTweeImport } from './twee-plan.js';

export interface TweeImportReport {
  /** The `StoryData.format` the file names, or null when it names none. */
  readonly format: string | null;
  readonly formatVersion: string | null;
  /** The story format whose logic the reader stripped; `generic` when only the shared Twee link syntax is read. */
  readonly reading: 'sugarcube-2' | 'harlowe' | 'chapbook' | 'snowman' | 'generic';
  /** Passages that became knots. */
  readonly passages: number;
  readonly choices: number;
  /** Logic blocks removed by the story format's own stripper; SugarCube link setters included. */
  readonly strippedMacros: number;
  /** The names of the passages left out as scripts, styles and the format's own special passages. */
  readonly skippedSpecial: readonly string[];
  readonly warnings: readonly string[];
}

export interface TweeImportPlan {
  /** Null when the file holds no passage to import. */
  readonly container: ImportedContainer | null;
  readonly report: TweeImportReport;
}

/** One story read from a Twee file or a published Twine HTML file. */
export interface TwineStoryImport {
  /** A stable selection key inside one input (`story-0`, or the story's IFID when it has one). */
  readonly key: string;
  readonly title: string;
  readonly ifid: string | null;
  readonly format: string | null;
  readonly formatVersion: string | null;
  /** Story tags, kept as keywords by the commit. */
  readonly tags: readonly string[];
  /** The colour Twine gives a story tag, when the archive carries one. */
  readonly tagColors: Readonly<Record<string, string>>;
  /** Script and stylesheet blocks the reader skipped, by their title or fallback name. Their bodies are never run. */
  readonly scripts: readonly string[];
  readonly styles: readonly string[];
  readonly plan: TweeImportPlan;
}

export interface TwineImport {
  readonly input: 'twee' | 'html';
  /** True when the HTML held more than one `<tw-storydata>` story. */
  readonly archive: boolean;
  readonly stories: readonly TwineStoryImport[];
}

export type TwineReadErrorCode = 'too-large' | 'too-many-stories' | 'too-many-passages' | 'not-twine-html' | 'empty';
export type TwineReadResult = { readonly ok: true; readonly value: TwineImport } | { readonly ok: false; readonly error: { readonly code: TwineReadErrorCode; readonly message: string } };

/** The report as the sentences the writer reads before confirming, in the order the dialog lists them. */
export function describeTweeReport(report: TweeImportReport): string[] {
  const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const read = report.reading === 'sugarcube-2' ? 'SugarCube 2' : [report.format ?? 'No story format', report.formatVersion].filter((p) => p !== null).join(' ');
  return [
    `Story format: ${read}${report.reading === 'generic' ? ' (shared links only)' : ''}.`,
    `${plural(report.passages, 'passage')} will become knots, with ${plural(report.choices, 'choice')}.`,
    `${report.strippedMacros} logic ${report.strippedMacros === 1 ? 'block' : 'blocks'} stripped — Twine story formats are programming environments.`,
    report.skippedSpecial.length === 0
      ? 'No script, style or special passage was skipped.'
      : `${plural(report.skippedSpecial.length, 'special passage')} skipped: ${report.skippedSpecial.join(', ')}.`,
  ];
}
