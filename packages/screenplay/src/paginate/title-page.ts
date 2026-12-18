/**
 * The title page's lines and the numbers in the margin: the title centred a third of the way down, the credit and
 * author below it, the date at the foot, and the `2.` page number at the top right from page 2. `paginate.ts` places
 * them around the script pages.
 */

import { textColumns } from '../width.js';
import { rowY, wrap } from './measure.js';
import { LAYOUT, type LayoutLine, type LineKind, type PaginateOptions } from './model.js';

function pick(entries: Readonly<Record<string, string>>, keys: readonly string[], fallback: string | undefined): string {
  for (const key of keys) {
    const value = entries[key];
    if (value !== undefined && value.trim() !== '') return value.trim();
  }
  return (fallback ?? '').trim();
}

function titleLine(kind: LineKind, text: string, col: number, row: number): LayoutLine {
  return {
    kind,
    text,
    x: LAYOUT.marginLeft + col * LAYOUT.charWidth,
    y: rowY(row),
    row: null,
    scene: null,
    source: null,
  };
}

/** The title page: title centred a third of the way down, credit and author below it, date at the foot. */
export function titleLines(entries: Readonly<Record<string, string>>, opts: PaginateOptions): LayoutLine[] {
  const lines: LayoutLine[] = [];
  const title = pick(entries, ['Title'], opts.title);
  let row = 18;
  for (const text of wrap(title, LAYOUT.columns).lines) {
    lines.push(titleLine('title', text, Math.floor((LAYOUT.columns - textColumns(text)) / 2), row));
    row += 1;
  }
  const author = pick(entries, ['Author', 'Authors'], opts.author);
  const credit = pick(entries, ['Credit'], 'by');
  row += 2;
  if (author !== '') {
    lines.push(titleLine('title', credit, Math.floor((LAYOUT.columns - textColumns(credit)) / 2), row));
    row += 2;
    lines.push(titleLine('title', author, Math.floor((LAYOUT.columns - textColumns(author)) / 2), row));
  }
  const date = pick(entries, ['Draft date', 'Date'], opts.date);
  if (date !== '') lines.push(titleLine('title', date, 0, 47));
  return lines;
}

export function pageNumberLine(number: number): LayoutLine {
  const text = `${number}.`;
  return {
    kind: 'pageNumber',
    text,
    x: LAYOUT.textRight - text.length * LAYOUT.charWidth,
    y: LAYOUT.pageNumberY,
    row: null,
    scene: null,
    source: null,
  };
}
