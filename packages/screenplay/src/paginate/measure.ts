/**
 * The measure helpers: wrapping text to a column on the grid, the sentence-end test that marks rows and finds where a
 * dialogue row may split, paragraph construction with its direction and column, and the row arithmetic the pager uses.
 */

import { needsBidi } from '@caotang/pdf-fonts';
import { paragraphDirection, type Direction } from '@caotang/pdf-fonts/bidi';

import type { TextRange } from '../types.js';
import { breakPieces, splitColumns, textColumns } from '../width.js';
import { LAYOUT, PARA_ALIGN, type Para, type ParaKind } from './model.js';

/** A sentence end: Latin `.`, `!`, `?` or `…`, the Arabic question mark, full stop or semicolon (U+061F, U+06D4, U+061B), the danda and double danda (U+0964, U+0965), or the CJK `。`, `！`, `？`, each with any closing quotes after it. */
const SENTENCE_END_RE = /(?:[.!?…\u061f\u06d4\u061b\u0964\u0965]["')\]”’]*|[。！？][」』）〉》"”’]*)$/;

/** Wrapped lines, and what joins each line to the one before it when the text is rewrapped: a space, or nothing. */
interface Wrapped {
  readonly lines: string[];
  /** `joins[i]` goes between line i and line i + 1. */
  readonly joins: string[];
}

/**
 * Words wrapped to a column, measured in grid columns (width.ts: a CJK character is two). A line breaks at white space,
 * and also between Chinese or Japanese characters. A piece wider than the column is broken, never dropped.
 */
export function wrap(text: string, width: number): Wrapped {
  const words = text.split(/\s+/).filter((word) => word !== '');
  const lines: string[] = [];
  const joins: string[] = [];
  let current = '';
  const push = (line: string, join: string): void => {
    if (lines.length > 0) joins.push(join);
    lines.push(line);
  };
  // What joins the line being built to the line before it.
  let currentJoin = ' ';
  for (const word of words) {
    breakPieces(word).forEach((piece, index) => {
      // The first piece of a word follows a space; the others join the piece before them directly.
      const joint = index === 0 ? ' ' : '';
      let rest = piece;
      while (textColumns(rest) > width) {
        if (current !== '') {
          push(current, currentJoin);
          currentJoin = joint;
          current = '';
        }
        const [head, tail] = splitColumns(rest, width);
        push(head, currentJoin);
        // A word broken at the column edge is one word: a rewrap joins its pieces with nothing between them.
        currentJoin = '';
        rest = tail;
      }
      if (current === '') current = rest;
      else if (textColumns(current) + joint.length + textColumns(rest) <= width) current += `${joint}${rest}`;
      else {
        push(current, currentJoin);
        currentJoin = joint;
        current = rest;
      }
    });
  }
  if (current !== '') push(current, currentJoin);
  return { lines, joins };
}

/** A paragraph's text as its lines join back: the text a rewrap starts from. */
export function joinLines(para: Para): string {
  return para.lines.map((line, i) => (i === 0 ? line : `${para.joins[i - 1] ?? ' '}${line}`)).join('');
}

/**
 * A paragraph's direction. Text with no Arabic, Hebrew or bidirectional control character is left to right unless the project
 * language is right to left and the text has no strong character at all, so Latin-only documents never reach the algorithm.
 */
function directionOf(text: string, neutral: Direction): Direction {
  if (neutral === 'ltr' && !needsBidi(text)) return 'ltr';
  return paragraphDirection(text, neutral);
}

export function makePara(
  kind: ParaKind,
  text: string,
  blankBefore: boolean,
  extra: {
    readonly sceneIndex?: number;
    readonly sceneNumber?: string;
    readonly cueName?: string;
    readonly source?: TextRange | null;
    readonly indent?: number;
    readonly width?: number;
    /** The direction of a paragraph that is wrapped again to a column, which keeps the one it had. */
    readonly dir?: Direction;
    /** The direction of a paragraph with no strong character. */
    readonly neutral?: Direction;
  } = {},
): Para {
  const width = extra.width ?? LAYOUT.width[kind];
  const { lines, joins } = wrap(text, width);
  return {
    kind,
    lines,
    joins,
    ends: lines.map((line) => SENTENCE_END_RE.test(line)),
    blankBefore,
    align: PARA_ALIGN[kind],
    indent: extra.indent ?? LAYOUT.indent[kind],
    width,
    dir: extra.dir ?? directionOf(text, extra.neutral ?? 'ltr'),
    sceneNumber: extra.sceneNumber ?? null,
    sceneIndex: extra.sceneIndex ?? null,
    cueName: extra.cueName ?? '',
    source: extra.source ?? null,
  };
}

/** The offsets in a row where a sentence ends and a space follows (screenplay.md §5.3). */
export function sentenceCuts(text: string): number[] {
  const cuts: number[] = [];
  // A Latin sentence end needs a space after it. A CJK one needs only more text: CJK puts no space between sentences.
  const pattern = /[.!?…\u061f\u06d4\u061b\u0964\u0965]["')\]”’]*(?= )|[。！？][」』）〉》"”’]*(?=\S)/g;
  for (let m = pattern.exec(text); m !== null; m = pattern.exec(text)) cuts.push(m.index + m[0].length);
  return cuts;
}

export function rowY(row: number): number {
  return LAYOUT.marginTop + row * LAYOUT.lineHeight + 10;
}

export function columnOf(para: Para, text: string): number {
  if (para.align === 'right') return LAYOUT.columns - textColumns(text);
  if (para.align === 'center') return Math.floor((LAYOUT.columns - textColumns(text)) / 2);
  // A right-to-left paragraph ends at the right edge of its own column (an unbreakable word wider than the column starts at the indent).
  if (para.dir === 'rtl') return para.indent + Math.max(0, para.width - textColumns(text));
  return para.indent;
}

export function rowsOf(paras: readonly Para[]): number {
  return paras.reduce((n, p) => n + p.lines.length + (p.blankBefore ? 1 : 0), 0);
}
