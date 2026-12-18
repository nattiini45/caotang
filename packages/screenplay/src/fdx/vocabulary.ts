/**
 * The FDX vocabulary in both directions. The reader's half (`FDX_READ_RULES`) maps Final Draft's paragraph types to
 * Fountain elements; the writer's half (`FDX_WRITTEN_PARAGRAPHS`) maps the elements it emits back to paragraph types.
 * This module also names the containers that hold script paragraphs, the types the import maps to something other than
 * action, the types that open a section, and the credit lines a title page opens its author with. A paragraph type
 * gained on either side is a row here.
 */

import type { ScreenplayElement } from '../types.js';

/** The containers whose paragraphs are script paragraphs. The root is the nameless top of a fragment. */
export const SCRIPT_CONTAINERS: ReadonlySet<string> = new Set(['', 'FinalDraft', 'Content']);

/** The credit lines a title page opens its author with. */
export const CREDIT_LINES: ReadonlySet<string> = new Set(['written by', 'by', 'screenplay by', 'story by', 'teleplay by', 'a screenplay by']);

/** The paragraph types that open a section at a fixed depth: TV templates' `New Act` and `Cold Opening`. */
const ACT_BREAK_DEPTHS: ReadonlyMap<string, 1 | 2 | 3> = new Map([
  ['New Act', 1],
  ['Cold Opening', 1],
]);

/**
 * The section depth of an outline element or an act break, or null for any other paragraph type. Final Draft's
 * "Send Outline to Script" writes `Outline 1` to `Outline 3` (Method Storyteller writes `Outline 4` too), and its TV
 * templates open an act with `New Act` and the cold open with `Cold Opening`. A Fountain section here is at most three
 * deep, so `Outline 4` is written at the third level.
 */
export function sectionDepthOf(type: string): 1 | 2 | 3 | null {
  const outline = /^Outline\s*([1-9])$/i.exec(type.trim());
  if (outline !== null) return Math.min(Number(outline[1]), 3) as 1 | 2 | 3;
  return ACT_BREAK_DEPTHS.get(type) ?? null;
}

/** The paragraph types this import maps to something other than action, and so never notices as unknown. */
export const PLAIN_TYPES: ReadonlySet<string> = new Set(['Scene Heading', 'Character', 'Transition', 'End of Act', 'Cast List', 'Summary', 'Note']);

/** How one non-structural FDX paragraph type becomes a Fountain element. */
export interface FdxReadRule {
  /** The element the paragraph becomes. */
  readonly element: 'action' | 'centered' | 'parenthetical' | 'dialogue' | 'transition' | 'character';
  /** The report counter the paragraph adds to. */
  readonly count?: 'lyrics' | 'actEnds';
  /** Write the text on one line. */
  readonly oneLine?: boolean;
  /** Wrap the text in round brackets when it does not start with one. */
  readonly parentheses?: boolean;
  /** `General`: centred when its `Alignment` is `Center`, otherwise action. */
  readonly byAlignment?: boolean;
  /** `Character`: the second cue in a dual-dialogue container takes the dual marker. */
  readonly dualCue?: boolean;
}

/**
 * FDX paragraph types to elements, the reader's half of the tag map, for every paragraph that is only its text.
 * `Scene Heading`, `Cast List`, `Summary`, `Note`, the outline and act-break types, and an unknown type have their own
 * handling in `fdx/importer.ts`.
 */
export const FDX_READ_RULES: Readonly<Record<string, FdxReadRule>> = {
  Action: { element: 'action' },
  Shot: { element: 'action' },
  // Fountain's `~` lyric line is not part of Caotang's Fountain, so the lyric stays printed as action.
  Lyrics: { element: 'action', count: 'lyrics' },
  // The act's closing line prints centred at the end of its last scene, as Final Draft prints it.
  'End of Act': { element: 'centered', count: 'actEnds', oneLine: true },
  General: { element: 'action', byAlignment: true },
  Character: { element: 'character', dualCue: true },
  Parenthetical: { element: 'parenthetical', parentheses: true },
  Dialogue: { element: 'dialogue' },
  Transition: { element: 'transition' },
};

/** How an element is written as an FDX `<Paragraph>`: its `Type`, its fixed attributes, and whether its text is one line. */
export interface FdxWrittenParagraph {
  readonly type: string;
  /** Attributes written after `Type`, each with its leading space. */
  readonly attrs?: string;
  /** FDX holds one line per paragraph: line breaks become spaces. */
  readonly oneLine?: boolean;
}

/**
 * Screenplay elements to FDX paragraph types, the writer's half of the tag map. A scene heading is not here: it carries
 * its `Number`, its paginated `SceneProperties` and a heading stripped of its scene number. Sections, synopses, notes,
 * boneyards and page breaks have no row and are never emitted (screenplay.md §2.2, §5.2).
 */
export const FDX_WRITTEN_PARAGRAPHS: Readonly<Partial<Record<ScreenplayElement['type'], FdxWrittenParagraph>>> = {
  action: { type: 'Action', oneLine: true },
  character: { type: 'Character' },
  parenthetical: { type: 'Parenthetical' },
  dialogue: { type: 'Dialogue', oneLine: true },
  transition: { type: 'Transition' },
  centered: { type: 'General', attrs: ' Alignment="Center"' },
};
