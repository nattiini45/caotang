/**
 * Pagination — [screenplay.md §5.3](../../../docs/architecture/screenplay.md). A Caotang-owned pass
 * over the element stream: elements and constants in, pages out. It is pure, so the page count and
 * the page-break rules are testable without a PDF library. The PDF writer only draws the lines this
 * pass places.
 *
 * The page-break rules of §5.3, each with a positive and a negative fixture in the tests:
 * - a scene heading is never the last text on a page: it is laid with the element after it, and a
 *   forced break does not separate the two;
 * - a character cue is never separated from its first line of dialogue, and a parenthetical stays
 *   with its cue (it may follow dialogue inside the block);
 * - dialogue splits only after a sentence end, with `(MORE)` at the foot and `NAME (CONT'D)` at the
 *   head of the next page, in every block that crosses a page, a tail included. A sentence end
 *   inside a wrapped row is a break point too: the row splits there, and the rest opens the next page;
 * - a transition never starts a page: it is kept with the element before it, and a forced break is
 *   not an element, so a transition after one goes before the break.
 *
 * Annotations do not print: a boneyard or a note is removed from every line (`printedText`).
 * Dual dialogue (`NAME ^`, screenplay.md §2.2) prints side by side: the first speaker in the left
 * column, the second in the right. A pair moves to the next page whole and never splits; a pair
 * taller than a page is laid one block after the other, which splits by the dialogue rules.
 *
 * A line that prints an element's own text carries that element's source range (`LayoutLine.source`), so a position on the
 * page maps back to the Fountain text. The range is the whole element: a wrapped line, an uppercased cue and both columns of a
 * dual pair point at their own element. Generated text (`(MORE)`, `(CONT'D)`, page and scene numbers, the title page) has none.
 *
 * A paragraph has a direction (Para.dir): an Arabic or Hebrew paragraph is right-aligned inside its own column and its lines are
 * marked `rtl`; the page itself is not mirrored (screenplay.md §5.3).
 *
 * Widths are grid columns (width.ts): a Chinese, Japanese or Korean character takes two, every other
 * character one, so the indents, the column widths and the 54-line page hold for CJK text. A line breaks
 * at white space and between Chinese or Japanese characters, with the kinsoku marks kept on their side.
 *
 * Estimates (screenplay.md §2.2, §5.2): a page count is the pagination's own count, and one page is
 * about one minute of screen time. The minute figure is an estimate, never a
 * timing.
 *
 * The implementation is split under `paginate/`: `model.ts` (the constants, geometry and shapes), `measure.ts` (wrapping,
 * sentence ends, paragraph construction and row arithmetic), `units.ts` (elements to units), `pager.ts` (the break
 * rules) and `title-page.ts` (the title page and page-number lines). This module re-exports the public names and
 * carries `paginate`, the scene lengths and the estimates.
 */

import type { ScreenplayElement } from './types.js';
import { LAYOUT, type LayoutPage, type PaginateOptions } from './paginate/model.js';
import { Pager } from './paginate/pager.js';
import { pageNumberLine, titleLines } from './paginate/title-page.js';
import { buildUnits } from './paginate/units.js';

export {
  LAYOUT,
  PAGE_GEOMETRY,
  PAGE_SIZES,
  SCENE_NUMBER_PLACEMENTS,
} from './paginate/model.js';
export type {
  LayoutLine,
  LayoutPage,
  LineKind,
  LineTag,
  PageGeometry,
  PageSize,
  PaginateOptions,
  SceneNumberPlacement,
} from './paginate/model.js';

/**
 * Lays out the elements on pages. Pure: the same elements and options always give the same
 * pages. The title page comes first when the source has a title page (the element the
 * Fountain renderer writes from front matter). It is not counted: script pages count from 1,
 * and the number is printed from page 2 (screenplay.md §5.3). The options only fill in what the
 * title page does not carry.
 */
export function paginate(elements: readonly ScreenplayElement[], opts: PaginateOptions = {}): LayoutPage[] {
  const pager = new Pager(opts.continued !== false, opts.sceneNumbers ?? 'off');
  for (const unit of buildUnits(elements, opts.neutralDirection ?? 'ltr')) pager.placeUnit(unit);
  const script = pager.finish();

  const pages: LayoutPage[] = [];
  let number = 1;
  const titleElement = elements.find((el) => el.type === 'title_page');
  const entries = titleElement !== undefined && titleElement.type === 'title_page' ? titleElement.entries : {};
  if (opts.titlePage !== false && titleElement !== undefined) {
    pages.push({ number: 0, kind: 'title', lines: titleLines(entries, opts) });
  }
  for (const lines of script) {
    const all = number >= 2 ? [...lines, pageNumberLine(number)] : [...lines];
    pages.push({ number, kind: 'script', lines: all });
    number += 1;
  }
  return pages;
}

/** The scene lengths of a pagination, in eighths of a page (FDX SceneProperties Length; screenplay.md §5.2). */
export interface SceneLength {
  /** The scene's index among the scene headings. */
  readonly scene: number;
  /** The page its heading lands on. */
  readonly page: number;
  readonly lengthEighths: number;
}

/** Each scene's length from its heading to the next heading (or the end), measured in layout rows. */
export function sceneLengths(pages: readonly LayoutPage[]): SceneLength[] {
  const marks: { scene: number; page: number; row: number }[] = [];
  let scriptPages = 0;
  let end = 0;
  for (const page of pages) {
    if (page.kind !== 'script') continue;
    for (const line of page.lines) {
      if (line.row === null) continue;
      const row = scriptPages * LAYOUT.linesPerPage + line.row;
      if (line.kind === 'scene' && line.scene !== null) marks.push({ scene: line.scene, page: page.number, row });
      end = Math.max(end, row + 1);
    }
    scriptPages += 1;
  }
  return marks.map((mark, i) => {
    const next = marks[i + 1];
    const rows = Math.max(1, (next?.row ?? end) - mark.row);
    return {
      scene: mark.scene,
      page: mark.page,
      lengthEighths: Math.max(1, Math.round((rows / LAYOUT.linesPerPage) * 8)),
    };
  });
}

/** One page is about one minute of screen time. An estimate, not a timing. */
export const MINUTES_PER_PAGE = 1;

/** The page count of a screenplay: the pagination's own count under the spec's constants. */
export function estimatePageCount(elements: readonly ScreenplayElement[], opts?: PaginateOptions): number {
  return paginate(elements, opts).length;
}

/** The screen-time estimate for a page count, at one minute per page. */
export function estimateRuntimeMinutes(pageCount: number): number {
  return pageCount * MINUTES_PER_PAGE;
}

