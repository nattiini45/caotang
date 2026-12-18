/**
 * The pager and the page-break rules: a scene heading is never the last text on a page, a cue stays with its first
 * dialogue line, dialogue splits only after a sentence end with `(MORE)` and `NAME (CONT'D)`, a transition never
 * starts a page, a dual-dialogue pair moves whole, and a forced break starts the next page. `paginate.ts` feeds the
 * units from `paginate/units.ts` in order and takes the pages out.
 */

import type { TextRange } from '../types.js';
import { textColumns } from '../width.js';
import { columnOf, rowsOf, rowY, sentenceCuts } from './measure.js';
import { LAYOUT, SCENE_NUMBER_PLACEMENTS, type BlockRow, type DualSide, type LayoutLine, type LineKind, type Para, type SceneNumberPlacement, type Unit } from './model.js';

/**
 * The place to break a block whose rows from `at` have `room` rows of page: the last sentence end
 * that fits, after its row or inside it. Null when no sentence end fits (the speech then splits at
 * the page edge, a known gap).
 */
function breakIn(rows: readonly BlockRow[], at: number, room: number): { readonly row: number; readonly cut: number | null } | null {
  if (room < 1) return null;
  for (let j = Math.min(rows.length - 1, at + room - 1); j >= at; j--) {
    const row = rows[j];
    if (row === undefined) continue;
    if (row.breakAfter && j < rows.length - 1) return { row: j, cut: null };
    const cut = row.cuts[row.cuts.length - 1];
    if (cut !== undefined) return { row: j, cut };
  }
  return null;
}

/** The sides a scene number prints on, by placement (screenplay.md §5.3). */
const SCENE_NUMBER_SIDES: Readonly<Record<SceneNumberPlacement, readonly ('left' | 'right')[]>> = {
  off: [],
  left: ['left'],
  right: ['right'],
  both: ['left', 'right'],
};

/** Places units on pages. The one stateful part of the pass; every rule is applied here. */
export class Pager {
  private readonly done: LayoutLine[][] = [];
  private current: LayoutLine[] = [];
  private used = 0;

  constructor(
    private readonly continued: boolean,
    private readonly sceneNumbers: SceneNumberPlacement,
  ) {}

  finish(): LayoutLine[][] {
    if (this.used > 0) this.done.push(this.current);
    this.current = [];
    this.used = 0;
    return this.done;
  }

  placeUnit(unit: Unit): void {
    switch (unit.kind) {
      case 'break':
        this.newPage();
        return;
      case 'paras':
        this.placeAtomic(unit.paras);
        return;
      case 'action':
        this.placeAction(unit.lead, unit.para, unit.trailer);
        return;
      case 'dialogue':
        this.placeDialogue(unit.lead, unit.cue, unit.parens, unit.items, unit.trailer);
        return;
      case 'dual':
        this.placeDual(unit);
        return;
    }
  }

  /**
   * A dual-dialogue pair: the lead, a blank row, then both columns from the same row. The pair is atomic, so it moves to
   * the next page whole. A pair taller than a page is laid as its two blocks in sequence, and the dialogue rules split them.
   */
  private placeDual(unit: Extract<Unit, { kind: 'dual' }>): void {
    const sideRows = (side: DualSide): number => side.cue.lines.length + side.body.reduce((n, p) => n + p.lines.length, 0);
    const pairRows = Math.max(sideRows(unit.left), sideRows(unit.right));
    const need = rowsOf(unit.lead) + 1 + pairRows + rowsOf(unit.trailer);
    if (need > LAYOUT.linesPerPage) {
      // The trailer stays with the second block, so a transition after the pair still never starts a page.
      unit.fallback.forEach((block, i) => {
        if (i < unit.fallback.length - 1 || unit.trailer.length === 0) this.placeUnit(block);
        else if (block.kind === 'dialogue') this.placeUnit({ ...block, trailer: [...block.trailer, ...unit.trailer] });
        else if (block.kind === 'paras') this.placeUnit({ kind: 'paras', paras: [...block.paras, ...unit.trailer] });
        else this.placeUnit(block);
      });
      return;
    }
    if (this.used > 0 && need > this.free()) this.newPage();
    for (const para of unit.lead) this.flow(para);
    this.blankRow();
    const top = this.used;
    for (const side of [unit.left, unit.right]) {
      let row = top;
      for (const para of [side.cue, ...side.body]) {
        for (const text of para.lines) {
          this.current.push({ kind: para.kind, text, x: LAYOUT.marginLeft + columnOf(para, text) * LAYOUT.charWidth, y: rowY(row), row, scene: null, ...(para.dir === 'rtl' ? { rtl: true as const } : {}), source: para.source });
          row += 1;
        }
      }
    }
    this.used = top + pairRows;
    this.placeAtomic(unit.trailer);
  }

  private free(): number {
    return LAYOUT.linesPerPage - this.used;
  }

  private newPage(): void {
    if (this.used > 0) this.done.push(this.current);
    this.current = [];
    this.used = 0;
  }

  /** A blank row is never the first row of a page. */
  private blankRow(): void {
    if (this.used > 0 && this.used < LAYOUT.linesPerPage) this.used += 1;
  }

  private line(kind: LineKind, text: string, col: number, source: TextRange | null, scene: number | null = null, sceneNumber: string | null = null, rtl = false): void {
    // Every caller makes room first. A line past the foot would be a unit broken without its rules.
    if (this.used >= LAYOUT.linesPerPage) throw new Error('paginate: a line was placed past the foot of its page');
    const row = this.used;
    this.used += 1;
    const y = rowY(row);
    this.current.push({ kind, text, x: LAYOUT.marginLeft + col * LAYOUT.charWidth, y, row, scene, ...(rtl ? { rtl: true as const } : {}), source });
    if (sceneNumber !== null) {
      if (!SCENE_NUMBER_PLACEMENTS.includes(this.sceneNumbers)) {
        // A placement the bus gains must be handled here, not printed as off.
        throw new Error(`Unknown scene-number placement: ${String(this.sceneNumbers)}`);
      }
      const width = textColumns(sceneNumber) * LAYOUT.charWidth;
      for (const side of SCENE_NUMBER_SIDES[this.sceneNumbers]) {
        const x = side === 'left' ? LAYOUT.sceneNumberLeftX : LAYOUT.textRight + LAYOUT.sceneNumberRightGap - width;
        this.current.push({ kind: 'sceneNumber', text: sceneNumber, x, y, row: null, scene, source: null });
      }
    }
  }

  private textLine(para: Para, text: string, first: boolean): void {
    const number = first && para.kind === 'scene' ? para.sceneNumber : null;
    const scene = first && para.kind === 'scene' ? para.sceneIndex : null;
    this.line(para.kind, text, columnOf(para, text), para.source, scene, number, para.dir === 'rtl');
  }

  /** Lines of one paragraph that are known to fit. */
  private placeTexts(para: Para, texts: readonly string[], first: boolean): void {
    texts.forEach((text, i) => this.textLine(para, text, first && i === 0));
  }

  /** Rows of a block, from `from` up to `to`. The walker has made room for them. */
  private placeRows(rows: readonly BlockRow[], from: number, to: number): void {
    for (let i = from; i < to; i++) {
      const row = rows[i];
      if (row === undefined) continue;
      // Only an oversized block reaches the foot here, and it splits at the page edge (a known gap).
      if (this.free() === 0) this.newPage();
      this.textLine(row.para, row.text, false);
    }
  }

  /** A paragraph's lines, opening a new page where they do not fit. Used where no rule of its own applies. */
  private flow(para: Para): void {
    if (para.blankBefore) this.blankRow();
    para.lines.forEach((text, i) => {
      if (this.free() === 0) this.newPage();
      this.textLine(para, text, i === 0);
    });
  }

  private more(): void {
    const col = LAYOUT.indent.dialogue + Math.floor((LAYOUT.width.dialogue - '(MORE)'.length) / 2);
    this.line('more', '(MORE)', col, null);
  }

  private continuation(cue: Para): void {
    if (!this.continued) return;
    this.line('continued', `${cue.cueName} (CONT'D)`, LAYOUT.indent.character, null);
  }

  /** Atomic paragraphs move as one when they fit a page; a larger run splits at the page edge without rules. */
  private placeAtomic(paras: readonly Para[]): void {
    if (paras.length === 0) return;
    if (this.used > 0 && rowsOf(paras) > this.free() && rowsOf(paras) <= LAYOUT.linesPerPage) this.newPage();
    for (const para of paras) this.flow(para);
  }

  private placeAction(lead: readonly Para[], para: Para, trailer: readonly Para[]): void {
    if (lead.length > 0) {
      // The heading and the first lines of the action after it land on one page (screenplay.md §5.3).
      const need = rowsOf(lead) + (para.blankBefore ? 1 : 0) + Math.min(para.lines.length, 2);
      if (this.used > 0 && need > this.free()) this.newPage();
      for (const leading of lead) this.flow(leading);
    }
    const reserve = rowsOf(trailer);
    const blank = para.blankBefore && this.used > 0 ? 1 : 0;
    if (para.lines.length + blank + reserve <= this.free()) {
      this.flow(para);
      this.placeAtomic(trailer);
      return;
    }
    // Widow control: never leave a single line at the foot of a page.
    if (this.used > 0 && this.free() - blank < 2) this.newPage();
    if (para.blankBefore) this.blankRow();
    let rest = [...para.lines];
    let first = true;
    while (rest.length > 0) {
      const free = this.free();
      if (free === 0) {
        this.newPage();
        continue;
      }
      // The last chunk carries the trailer with it, so a transition stays with the line before it.
      if (rest.length + reserve <= free) {
        this.placeTexts(para, rest, first);
        this.placeAtomic(trailer);
        return;
      }
      // Leave at least one line for the next page, and never strand a single line there.
      let n = Math.min(rest.length - 1, free);
      if (rest.length - n === 1 && n > 1) n -= 1;
      if (n < 1) {
        this.newPage();
        continue;
      }
      this.placeTexts(para, rest.slice(0, n), first);
      first = false;
      rest = rest.slice(n);
      this.newPage();
    }
  }

  /** Whether the head and some leading rows of a block fit this page, with a sentence end after them. */
  private splittable(head: number, rows: readonly BlockRow[], more: number): boolean {
    return breakIn(rows, 0, this.free() - head - more) !== null;
  }

  private placeDialogue(
    lead: readonly Para[],
    cue: Para,
    parens: readonly Para[],
    items: readonly Para[],
    trailer: readonly Para[],
  ): void {
    const more = this.continued ? 1 : 0;
    // Every printed row after the head. A row splits at a sentence end inside it when the page breaks there.
    const rows: BlockRow[] = [];
    for (const para of items) {
      const speech = para.kind === 'dialogue';
      para.lines.forEach((text, index) => {
        rows.push({ para, text, breakAfter: speech && para.ends[index] === true, cuts: speech ? sentenceCuts(text) : [] });
      });
    }
    const head = rowsOf(lead) + (cue.blankBefore ? 1 : 0) + cue.lines.length + rowsOf(parens);
    // A head this tall leaves no room for the rules, so it is laid as text and the page edge splits it (a known gap).
    if (head + 2 > LAYOUT.linesPerPage) {
      this.placeAtomic([...lead, cue, ...parens, ...items, ...trailer]);
      return;
    }
    const reserve = rowsOf(trailer);
    const whole = head + rows.length + reserve;
    if (this.used > 0 && whole > this.free()) {
      // A cue block with a tail that fits a page moves whole, as an atomic unit would (screenplay.md §5.3).
      const movesWhole = items.length > 1 && whole <= LAYOUT.linesPerPage;
      if (movesWhole || !this.splittable(head, rows, more)) this.newPage();
    }

    for (const para of lead) this.flow(para);
    this.flow(cue);
    for (const para of parens) this.flow(para);

    let at = 0;
    for (;;) {
      const free = this.free();
      if (rows.length - at + reserve <= free) {
        this.placeRows(rows, at, rows.length);
        this.placeAtomic(trailer);
        return;
      }
      const room = free - more;
      const found = breakIn(rows, at, room);
      let next: number;
      if (found === null) {
        // No sentence end fits on this page, so the speech splits mid-sentence (a known gap).
        next = Math.max(at + 1, Math.min(rows.length - 1, at + room));
        if (next >= rows.length) {
          this.placeRows(rows, at, rows.length);
          this.placeAtomic(trailer);
          return;
        }
        this.placeRows(rows, at, next);
      } else if (found.cut === null) {
        next = found.row + 1;
        this.placeRows(rows, at, next);
      } else {
        // The sentence ends inside a row: its first part stays on this page, and the rest opens the next.
        const row = rows[found.row] as BlockRow;
        const first = row.text.slice(0, found.cut);
        const rest = row.text.slice(found.cut).trimStart();
        rows.splice(
          found.row,
          1,
          { para: row.para, text: first, breakAfter: true, cuts: sentenceCuts(first) },
          { para: row.para, text: rest, breakAfter: row.breakAfter, cuts: sentenceCuts(rest) },
        );
        next = found.row + 1;
        this.placeRows(rows, at, next);
      }
      if (this.continued) this.more();
      this.newPage();
      this.continuation(cue);
      at = next;
    }
  }
}
