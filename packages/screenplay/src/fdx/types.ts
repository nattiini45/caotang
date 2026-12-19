/**
 * The FDX shapes shared by the reader, the importer, the writer and the import report: the MIME type, one script
 * paragraph and its runs, the import report and its seeds, and the render options and renderer seam. `fdx.ts` is the
 * public face that re-exports them all.
 */

import type { FlatBlock } from '../flat-block.js';
import type { FdxCodexSeed, FdxProductionData } from '../fdx-extras.js';
import type { ImportedScript } from '../import.js';
import type { PageSize } from '../paginate.js';
import type { FountainRenderOptions } from '../render-fountain.js';

export const FDX_MIME = 'application/xml';

/** A piece of a paragraph, in order: a `<Text>` run with its style tokens, or a script note anchored there. */
export type FdxSegment =
  | { readonly kind: 'text'; readonly text: string; readonly style: readonly string[] }
  | { readonly kind: 'note'; readonly text: string };

/** One script `<Paragraph>` as read from the file. */
export interface FdxParagraph {
  readonly type: string;
  /** The printed text: every run but hidden ones, joined, with no markup. */
  readonly text: string;
  readonly alignment: string | null;
  /** From `SceneProperties Length`, in eighths of a page. Null when absent or unreadable. */
  readonly lengthEighths: number | null;
  /** The index of the `DualDialogue` container this paragraph sits in, or null. */
  readonly container: number | null;
  /** From the `Number` attribute, trimmed. Null when absent or blank. */
  readonly number: string | null;
  /** The runs and anchored notes, in order. */
  readonly segments: readonly FdxSegment[];
  /** The text of `SceneProperties/Summary`, on one line. Null when there is none. */
  readonly summary: string | null;
  /** `SceneProperties Title`, on one line. Null when absent or blank. */
  readonly sceneTitle: string | null;
  /** `SceneProperties Color` as `#rrggbb`. Null when absent, unreadable or white (Final Draft's "no colour"). */
  readonly sceneColour: string | null;
}

/** What an FDX import kept in Fountain markup, and what it could not keep, counted for the import dialog. */
export interface FdxImportReport {
  /** Script notes kept as Fountain notes (`[[…]]`): inline, from the `ScriptNotes` list, and unanchored. */
  readonly notes: number;
  /** Of those, the notes with no place in the script, put at the end of the last scene. */
  readonly unanchoredNotes: number;
  /** Hidden-text runs kept as Fountain notes, never as printed text. */
  readonly hiddenRuns: number;
  /** Dual-dialogue pairs, written with Fountain's `^`. */
  readonly dualDialogues: number;
  /** Scene summaries kept as scene synopses. */
  readonly summaries: number;
  /** Runs whose strikeout was dropped (the text is kept). */
  readonly strikeouts: number;
  /** Runs on a scene heading, cue or transition whose bold, italic or underline was dropped (the text is kept). */
  readonly plainedRuns: number;
  /** Scenes whose `SceneProperties Title` names their binder node (the heading stays in the text). */
  readonly sceneTitles: number;
  /** Scenes whose `SceneProperties Color` becomes a binder label. */
  readonly sceneColours: number;
  /** Outline elements (`Outline 1` to `Outline 4`) and act breaks (`New Act`, `Cold Opening`) made sections, which become folders. */
  readonly outlineSections: number;
  /** Of those, `Outline 4` elements, written at the third level, the deepest a Fountain section has here. */
  readonly deepOutlines: number;
  /** `Summary` paragraphs kept as the synopsis of the section or scene above them. */
  readonly outlineSummaries: number;
  /** `Summary` paragraphs with no section or scene heading right above them, kept as notes. */
  readonly summaryNotes: number;
  /** `Note` paragraphs kept as Fountain notes. */
  readonly noteParagraphs: number;
  /** `End of Act` paragraphs kept as centred text at the end of the act. */
  readonly actEnds: number;
  /** `Lyrics` paragraphs kept as action. */
  readonly lyrics: number;
  /** `Cast List` paragraphs taken out of the script and offered as codex seeds. */
  readonly castListLines: number;
  /** Cast List lines whose description is longer than a codex description may be, kept whole in the script as notes. */
  readonly castListNotes: number;
  /** Codex seeds offered with their description cut to fit (the whole text stays in the script, see `castListNotes`). */
  readonly cutSeedDescriptions: number;
  /** Seed names left out: longer than the codex allows, or past the most one import offers. */
  readonly skippedSeeds: number;
  /** The production data the file holds and the import does not keep, counted per kind. */
  readonly production: FdxProductionData;
}

export interface FdxImportedScript extends ImportedScript {
  readonly report: FdxImportReport;
  /**
   * Codex entries Final Draft already lists (SmartType characters and locations, the cast, the character highlighting
   * and Cast List lines), offered unticked. The import writes none of them unless the caller passes the ticked ones to
   * `screenplay.import` as `codex`.
   */
  readonly seeds: readonly FdxCodexSeed[];
}

export interface FdxRenderResult {
  readonly xml: string;
  /** What was left out, in order: never silent (screenplay.md §5.2, D11). */
  readonly notes: readonly string[];
}

export interface FdxRenderOptions extends FountainRenderOptions {
  /** The paper the file's PageLayout declares. Letter when absent; pagination's line count is unchanged on A4 (#19). */
  readonly pageSize?: PageSize;
}

export interface FdxRenderer {
  emit(blocks: readonly FlatBlock[], opts: FdxRenderOptions): Promise<Blob>;
}
