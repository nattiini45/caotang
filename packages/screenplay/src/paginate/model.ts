/**
 * The page model: the layout constants and the two papers' geometry, the line and page shapes, the paginate options,
 * and the paragraph, dual-column and unit shapes the pager places. `paginate.ts` re-exports the public names and
 * drives the units and the pager over them; `paginate/measure.ts` builds the paragraphs and `paginate/pager.ts`
 * decides where the pages break.
 */

import type { Direction } from '@caotang/pdf-fonts/bidi';

import type { TextRange } from '../types.js';

/**
 * The layout constants (screenplay.md §5.3): 12pt Courier, US Letter, 1.5in left margin,
 * 1.0in elsewhere, single-spaced. All horizontal values are in characters from the left
 * margin, all vertical values in points. Courier Prime (A3) is metrically the same as
 * Courier, so the layout does not change when the embedded font lands with the PDF library.
 * The page values (`pageWidth`, `pageHeight`, `marginRight`, `marginBottom`) are US Letter's; {@link PAGE_GEOMETRY}
 * holds A4's. The grid and the text block are the same on both papers.
 */
export const LAYOUT = Object.freeze({
  pageWidth: 612,
  pageHeight: 792,
  marginLeft: 108,
  marginRight: 72,
  marginTop: 72,
  marginBottom: 72,
  charWidth: 7.2,
  lineHeight: 12,
  /** (792 - 72 - 72) / 12. The spec's "~55" is this figure for its own margins. The PDF-library benchmark calibrates it. */
  linesPerPage: 54,
  /** The text width in characters: (612 - 108 - 72) / 7.2. */
  columns: 60,
  /** Baseline of the page number, half an inch from the top edge. */
  pageNumberY: 46,
  /** The right edge of the text block: marginLeft + columns * charWidth. The page number and the right scene number are placed from it, on every paper. */
  textRight: 540,
  sceneNumberLeftX: 54,
  /** A right-margin scene number ends this far right of the text block (a quarter inch). */
  sceneNumberRightGap: 18,
  indent: {
    scene: 0,
    action: 0,
    character: 22,
    parenthetical: 16,
    dialogue: 10,
    transition: 0,
    centered: 0,
  },
  width: {
    scene: 60,
    action: 60,
    character: 38,
    parenthetical: 20,
    dialogue: 35,
    transition: 60,
    centered: 60,
  },
  /**
   * The two columns of a dual-dialogue pair, in characters from the left margin. Each column is 27 characters of
   * dialogue, with a three-column gutter. The dialogue and the parentheticals sit inside their column (the left
   * parenthetical ends by column 3 + 21 = 24, the right one by 33 + 21 = 54). The cue wraps at 23, the room its indent
   * leaves: the left cue ends by column 7 + 23 = 30, where the right column starts, and the right cue by 37 + 23 = 60, the
   * right margin, so neither cue reaches the other column or the margin.
   */
  dual: {
    left: { character: 7, parenthetical: 3, dialogue: 0 },
    right: { character: 37, parenthetical: 33, dialogue: 30 },
    width: { character: 23, parenthetical: 21, dialogue: 27 },
  },
});

/** The papers the screenplay PDF is set on (screenplay.md §5.3). The bus holds the same list for the recipe option. */
export const PAGE_SIZES = ['Letter', 'A4'] as const;

export type PageSize = (typeof PAGE_SIZES)[number];

/** What a paper changes: the page, and the margins that fall out of the text block sitting at the same place on it. */
export interface PageGeometry {
  readonly pageWidth: number;
  readonly pageHeight: number;
  /** `pageWidth - textRight`. */
  readonly marginRight: number;
  /** `pageHeight - marginTop - linesPerPage * lineHeight`: A4's extra height falls here, as white space at the foot of the page. */
  readonly marginBottom: number;
}

/**
 * The papers' geometry. Letter is {@link LAYOUT}'s own. A4 is 210 × 297 mm (595.28 × 841.89 points) with the same 1.5in left
 * margin, top margin, 60-column text block and 54 lines, so a script breaks at the same lines on both papers and its page count
 * and minute estimate agree.
 */
export const PAGE_GEOMETRY: Readonly<Record<PageSize, PageGeometry>> = Object.freeze({
  Letter: Object.freeze({ pageWidth: 612, pageHeight: 792, marginRight: 72, marginBottom: 72 }),
  A4: Object.freeze({ pageWidth: 595.28, pageHeight: 841.89, marginRight: 55.28, marginBottom: 121.89 }),
});


export type LineKind =
  | 'scene'
  | 'action'
  | 'character'
  | 'parenthetical'
  | 'dialogue'
  | 'transition'
  | 'centered'
  | 'more'
  | 'continued'
  | 'title'
  | 'pageNumber'
  | 'sceneNumber';

/** A standard structure role a tagged line takes (PDF 32000-1 §14.8.4), when the file is written marked. */
export type LineTag = 'Title' | 'H1' | 'H2' | 'P' | 'Note' | 'Quote' | 'Code' | 'LI' | 'Figure';

export interface LayoutLine {
  readonly kind: LineKind;
  readonly text: string;
  /** The role the line's marked content takes, when the PDF is written marked (`PdfInfo.profile`). Absent: an artifact. */
  readonly tag?: LineTag;
  /** Points from the left edge of the page to the start of the text. */
  readonly x: number;
  /** Baseline in points from the top edge of the page. */
  readonly y: number;
  /** Row within the page's text area, from zero. Null for the title page and the margins. */
  readonly row: number | null;
  /** The scene the line opens, on the first line of a scene heading. */
  readonly scene: number | null;
  /** Set on a line of a right-to-left paragraph, which the writer lays out from its right edge; absent on every other line. */
  readonly rtl?: true;
  /**
   * The span of the Fountain text of the element this line prints, when the elements were located (the parser's own are).
   * Null for generated text and for the title page; the writers ignore it.
   */
  readonly source: TextRange | null;
}

export interface LayoutPage {
  /**
   * The page's number. Script pages count from 1, and the number is printed from page 2 (screenplay.md §5.3). The title
   * page is not counted, as in every screenplay: it is page 0, and it carries no number.
   */
  readonly number: number;
  readonly kind: 'title' | 'script';
  readonly lines: readonly LayoutLine[];
}

/**
 * The scene-number placements the paginator prints, one list for the type and the
 * runtime guard. The bus holds the same placements for the recipe option
 * (`packages/bus/src/descriptors-project.ts`); this package cannot import the bus
 * (the dependency edge would run the wrong way), so a placement the bus gains is
 * caught here — the guard below throws on one this list does not name, rather than
 * printing it as off.
 */
export const SCENE_NUMBER_PLACEMENTS = ['off', 'left', 'right', 'both'] as const;

export type SceneNumberPlacement = (typeof SCENE_NUMBER_PLACEMENTS)[number];

export interface PaginateOptions {
  /** Lay out the title page from the title_page element (default true). */
  readonly titlePage?: boolean;
  /** Fallbacks for the title page when the source has no entry for them. */
  readonly title?: string;
  readonly author?: string;
  readonly date?: string;
  /**
   * Scene numbers in the margins. A heading's own `#n#` number is used when it has one,
   * otherwise a running count. Off by default (screenplay.md §5.3).
   */
  readonly sceneNumbers?: SceneNumberPlacement;
  /** `(MORE)` and `NAME (CONT'D)` on split dialogue (default true). */
  readonly continued?: boolean;
  /**
   * The direction of a paragraph with no strong character, such as a number or a row of dots: the direction of the project's
   * language (screenplay.md §5.3). Default left to right.
   */
  readonly neutralDirection?: Direction;
}

export type ParaKind = 'scene' | 'action' | 'character' | 'parenthetical' | 'dialogue' | 'transition' | 'centered';

/** How each paragraph kind is aligned in its column. */
export const PARA_ALIGN: Readonly<Record<ParaKind, 'left' | 'center' | 'right'>> = {
  scene: 'left',
  action: 'left',
  character: 'left',
  parenthetical: 'left',
  dialogue: 'left',
  transition: 'right',
  centered: 'center',
};

/** One element, wrapped to its column. */
export interface Para {
  readonly kind: ParaKind;
  readonly lines: readonly string[];
  /** What joins each line to the next when a dual-dialogue column rewraps the text: a space, or nothing between CJK characters. */
  readonly joins: readonly string[];
  /** Dialogue only: line i ends a sentence, so the text may split after it. */
  readonly ends: readonly boolean[];
  readonly blankBefore: boolean;
  readonly align: 'left' | 'center' | 'right';
  /** The column a left-aligned line starts at, in characters from the left margin. */
  readonly indent: number;
  /** The width of the column the paragraph is wrapped to, in characters. */
  readonly width: number;
  /** The paragraph's direction, from its first strong character (rules P2 and P3 of UAX #9). */
  readonly dir: Direction;
  /** The scene number printed in the margin, on a scene heading. */
  readonly sceneNumber: string | null;
  /** The scene index, on a scene heading. */
  readonly sceneIndex: number | null;
  /** The cue as printed, on a character element. `(CONT'D)` is appended to it on the next page. */
  readonly cueName: string;
  /** The element's span in the source, null when the element was not located. */
  readonly source: TextRange | null;
}

/** A cue block still being read: its lead, its cue, its leading parentheticals, and what follows them. */
export interface OpenCue {
  /** Scene headings waiting to be laid with this block. */
  readonly lead: readonly Para[];
  readonly cue: Para;
  readonly parens: Para[];
  /** The dialogue and parentheticals after the leading parentheticals, in order. */
  readonly items: Para[];
}

/** One side of a dual-dialogue pair, wrapped to its column: the cue, then the parentheticals and the dialogue. */
export interface DualSide {
  readonly cue: Para;
  readonly body: readonly Para[];
}

/**
 * One thing the pager places. `paras` is atomic. `action` splits at any line. `dialogue` is a cue
 * block: its cue, its leading parentheticals, and the dialogue and parentheticals after them (`items`).
 * It splits only after a sentence end of dialogue. `trailer` holds a transition glued to the unit: it
 * is never first on a page, so the unit's last line must keep it company. `break` is a forced page
 * break (`===`). A `lead` is a scene heading that must share a page with the unit after it.
 */
export type Unit =
  | { readonly kind: 'paras'; readonly paras: readonly Para[] }
  | { readonly kind: 'action'; readonly lead: readonly Para[]; readonly para: Para; readonly trailer: readonly Para[] }
  | {
      readonly kind: 'dialogue';
      readonly lead: readonly Para[];
      readonly cue: Para;
      readonly parens: readonly Para[];
      readonly items: readonly Para[];
      readonly trailer: readonly Para[];
    }
  | {
      readonly kind: 'dual';
      readonly lead: readonly Para[];
      readonly left: DualSide;
      readonly right: DualSide;
      /** The two blocks as ordinary cue blocks, laid in sequence when the pair is taller than a page. */
      readonly fallback: readonly Unit[];
      readonly trailer: readonly Para[];
    }
  | { readonly kind: 'break' };

/** One printed row of a cue block after its head. A row can split inside, at a sentence end, when the page breaks there. */
export interface BlockRow {
  readonly para: Para;
  readonly text: string;
  /** The row ends a sentence of dialogue, so the page may break after it. */
  readonly breakAfter: boolean;
  /** Offsets just after a sentence end that a space follows, inside the row: the page may break at them. */
  readonly cuts: readonly number[];
}
