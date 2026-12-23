/**
 * The page content stream: lines of positioned text written as PDF operators, a planned line's runs in logical order
 * (`writePlan`), and the runs of fallback and emoji fonts a line's units cut into (`runsOf`). `writer.ts` calls
 * `contentStream` once per page, marking tagged lines through `PageMarks`.
 */

import { isBidiControl, isEmojiCluster } from '@caotang/pdf-fonts';

import { LAYOUT } from '../paginate.js';
import { isPrintable } from '../winansi.js';
import { textUnits, unitColumns } from '../width.js';
import { SHAPED_FONT } from './fonts.js';
import { num, pdfString, utf16Hex } from './strings.js';
import { rtlLineKey, type PageMarks, type PdfCidFont, type PdfCidGlyph, type PdfColourEmojiFont, type PdfColourGlyph, type PdfEmojiFont, type PdfEmojiGlyph, type PdfRtlFonts, type PdfRtlItem, type PdfShapedGlyph, type PdfText } from './types.js';

/** Text that is all WinAnsi in the Latin-1 range: one unit a character, each one column in Courier Prime. */
const LATIN = /^[\x20-\x7e\xa0-\xff]*$/;

export function contentStream(lines: readonly PdfText[], pageHeight: number, fallback?: PdfCidFont, emoji?: PdfEmojiFont, rtl?: PdfRtlFonts, colour?: PdfColourEmojiFont, marks?: PageMarks): string {
  const parts = ['BT', '/F1 12 Tf'];
  let current = 'F1';
  const setFont = (name: string, size = 12): void => {
    if (current !== name) parts.push(`/${name} ${size} Tf`);
    current = name;
  };
  /** The units of a stretch of a line, each run placed at its column from `x`. */
  const writeUnits = (units: readonly string[], x: number, y: string): void => {
    for (const run of runsOf(units, fallback, emoji, colour)) {
      if (run.font === 'C' && colour !== undefined) {
        // Each colour emoji is placed on its own, centred in its two-column cell, by the one byte of its code.
        (run.glyphs as PdfColourGlyph[]).forEach((glyph, i) => {
          setFont(`CE${glyph.font + 1}`, colour.size);
          parts.push(`1 0 0 1 ${num(x + (run.column + 2 * i) * LAYOUT.charWidth + glyph.dx)} ${y} Tm`, `<${glyph.code.toString(16).toUpperCase().padStart(2, '0')}> Tj`);
        });
        continue;
      }
      if (run.font === 'F3' && emoji !== undefined) {
        // Each emoji is placed on its own, centred in its two-column cell.
        setFont('F3', emoji.size);
        (run.glyphs as PdfEmojiGlyph[]).forEach((glyph, i) => {
          parts.push(`1 0 0 1 ${num(x + (run.column + 2 * i) * LAYOUT.charWidth + glyph.dx)} ${y} Tm`, `${cidString([glyph])} Tj`);
        });
        continue;
      }
      parts.push(`1 0 0 1 ${num(x + run.column * LAYOUT.charWidth)} ${y} Tm`);
      if (run.font === 'F1') {
        setFont('F1');
        parts.push(`(${pdfString(run.text)}) Tj`);
      } else {
        setFont('F2');
        parts.push(`${cidString(run.glyphs as PdfCidGlyph[])} Tj`);
      }
    }
  };
  for (const line of lines) {
    const y = num(pageHeight - line.y);
    // A marked file wraps each line: its role's BDC with the next MCID, or /Artifact for the lines the structure skips.
    const wrap = marks === undefined ? undefined : line.tag === undefined ? ('/Artifact BMC' as const) : (`/${line.tag} << /MCID ${marks.roles.length} >> BDC` as const);
    if (line.tag !== undefined) marks?.roles.push(line.tag);
    if (wrap !== undefined) parts.push(wrap);
    const plan = rtl?.lines.get(rtlLineKey(line.text, line.rtl === true));
    if (plan !== undefined) {
      writePlan(plan, line, y, pageHeight, setFont, writeUnits, parts);
      if (wrap !== undefined) parts.push('EMC');
      continue;
    }
    // A line whose every unit is one Courier Prime column is one string, as the writer always wrote it.
    const units = LATIN.test(line.text) ? null : textUnits(line.text);
    if (units === null || units.every((unit) => unit.length === 1 && unitColumns(unit) === 1 && fontOf(unit, fallback, emoji, colour) === 'F1')) {
      setFont('F1');
      parts.push(`1 0 0 1 ${num(line.x)} ${y} Tm`, `(${pdfString(line.text)}) Tj`);
      if (wrap !== undefined) parts.push('EMC');
      continue;
    }
    // A line with fallback glyphs or emoji is written as runs, each placed at its first unit's column.
    writeUnits(units, line.x, y);
    if (wrap !== undefined) parts.push('EMC');
  }
  parts.push('ET');
  return parts.join('\n');
}

/** The marked content that gives a reader the text a stretch of the page stands for (PDF 32000-1 §14.9.4). */
/** Marked content with no properties: it ends a text item in pdf.js and carries no text. */
const PLAIN_SPAN = '/Span BMC';
const actualText = (text: string): string => `/Span << /ActualText <FEFF${utf16Hex(text)}> >> BDC`;

/**
 * A planned line: its runs in logical order, each at its column. A shaped run is set glyph by glyph; a run of the other fonts
 * is written as any line's units are. A run whose drawn text differs from its logical text, and every shaped run, carries
 * its logical text for copying.
 */
function writePlan(
  plan: readonly PdfRtlItem[],
  line: PdfText,
  y: string,
  pageHeight: number,
  setFont: (name: string, size?: number) => void,
  writeUnits: (units: readonly string[], x: number, y: string) => void,
  parts: string[],
): void {
  for (const item of [...plan].sort((a, b) => a.order - b.order)) {
    const x = line.x + item.column * LAYOUT.charWidth;
    if (item.kind === 'shaped') {
      // Only the Indic scripts carry their typed text as marked content. Arabic and Hebrew glyphs are drawn in visual order
      // with the text of each in ToUnicode, so a reader puts the words back in logical order by the bidirectional algorithm,
      // as it does for any right-to-left text (see the header).
      const marked = item.font !== 'arabic' && item.font !== 'hebrew';
      if (marked) parts.push(actualText(item.source));
      setFont(SHAPED_FONT[item.font]);
      const show = (glyph: PdfShapedGlyph): void => {
        parts.push(`1 0 0 1 ${num(x + glyph.x)} ${num(pageHeight - line.y + glyph.y)} Tm`, `${cidString([glyph])} Tj`);
      };
      item.glyphs.filter((glyph) => glyph.final !== true).forEach(show);
      if (marked) parts.push('EMC');
      // The marks after a right-to-left word's last letter are drawn first, at its left end, but pdf.js appends a mark to the text
      // item that is open, which is the word before. They are written after their word, each run in an item of its own that
      // marked content ends, so a reader finds the word's item and then its marks, in logical order.
      const finals = item.glyphs.filter((glyph) => glyph.final === true);
      if (finals.length > 0) {
        parts.push(PLAIN_SPAN);
        finals.forEach(show);
        parts.push('EMC');
      }
      continue;
    }
    const copied = item.text !== item.source;
    if (copied) parts.push(actualText(item.source));
    writeUnits(textUnits(item.text), x, y);
    if (copied) parts.push('EMC');
  }
}

/** The font a unit prints in: F1 Courier Prime, F2 the CJK fallback, F3 the emoji fallback, C the colour emoji. A unit no font has is F1, as "?". */
function fontOf(unit: string, fallback?: PdfCidFont, emoji?: PdfEmojiFont, colour?: PdfColourEmojiFont): 'F1' | 'F2' | 'F3' | 'C' {
  if (unit.length > 1 || unit.charCodeAt(0) >= 0x231a) {
    if (isEmojiCluster(unit)) {
      if (colour?.glyphs.has(unit) === true) return 'C';
      return emoji?.glyphs.has(unit) === true ? 'F3' : 'F1';
    }
  }
  const base = String.fromCodePoint(unit.codePointAt(0) ?? 0x3f);
  if (isPrintable(base)) return 'F1';
  if (fallback?.glyphs.has(base) === true) return 'F2';
  if (emoji?.glyphs.has(unit) === true) return 'F3';
  return 'F1';
}

interface Run {
  readonly column: number;
  readonly font: 'F1' | 'F2' | 'F3' | 'C';
  /** The text a Courier Prime run prints: each unit's character, or "?" for a unit no font has. */
  text: string;
  /** The fallback glyphs of an F2, F3 or colour run. */
  readonly glyphs: (PdfCidGlyph | PdfEmojiGlyph | PdfColourGlyph)[];
  /** Set when the run's last unit is wider than what it prints ("?" for an emoji), so the next unit starts a new run. */
  closed: boolean;
}

/** A line's units cut into runs of one font each, with the grid column each run starts at. */
function runsOf(units: readonly string[], fallback?: PdfCidFont, emoji?: PdfEmojiFont, colour?: PdfColourEmojiFont): Run[] {
  const runs: Run[] = [];
  let column = 0;
  for (const unit of units) {
    // A bidirectional control character prints nothing and takes no column, planned line or not.
    if (isBidiControl(unit)) continue;
    const font = fontOf(unit, fallback, emoji, colour);
    const cols = unitColumns(unit);
    const base = String.fromCodePoint(unit.codePointAt(0) ?? 0x3f);
    let last = runs[runs.length - 1];
    if (last === undefined || last.font !== font || last.closed) {
      last = { column, font, text: '', glyphs: [], closed: false };
      runs.push(last);
    }
    if (font === 'F1') {
      // A selector after a character prints nothing; a unit of several code points no font has is one "?".
      const printed = isPrintable(base) ? base : '?';
      last.text += printed;
      if (cols !== 1) last.closed = true;
    } else if (font === 'F2') {
      last.glyphs.push(fallback?.glyphs.get(base) as PdfCidGlyph);
    } else if (font === 'C') {
      last.glyphs.push(colour?.glyphs.get(unit) as PdfColourGlyph);
    } else {
      last.glyphs.push(emoji?.glyphs.get(unit) as PdfEmojiGlyph);
    }
    column += cols;
  }
  return runs;
}

/** A hexadecimal string of fallback glyph codes, two bytes each (Identity-H). */
function cidString(glyphs: readonly { readonly cid: number }[]): string {
  return `<${glyphs.map((glyph) => glyph.cid.toString(16).toUpperCase().padStart(4, '0')).join('')}>`;
}
