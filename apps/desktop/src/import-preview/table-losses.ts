/**
 * The table import's loss sentences (#288, #289): what a CSV/TSV parse, an Excel workbook read or a column mapping
 * could not keep, each worded once in the interface language as the report lists it. Pure: `table-source.ts` calls
 * these when it plans a preview. The mapping loss codes and the parse loss codes are the packages' own.
 */

/* lingui-set comment="The CSV/TSV table import. Interpolated values: file, column, value and row name text; count, rows, line and limit are counts; encoding is an encoding's name." */

import { plural, t } from '@lingui/core/macro';
import type { TableParse } from '@caotang/import-table';

import type { PreviewLoss } from './model.js';

/** The workbook counts a workbook loss names (the cached worksheet's own fields). */
export interface WorkbookLossCounts {
  readonly times: number;
  readonly truncatedCells: number;
}

/** Each mapping loss code's sentence, from the row, the cell's value and the column's name. */
const MAPPING_LOSSES: Readonly<Record<string, (line: number, value: string, column: string | undefined) => string>> = {
  'bad-date': (line, value) => t`A date could not be read in row ${{ line }}: ${{ value }}. Choose the date format it uses.`,
  'unknown-part': (line, value) => t`The part marker ${{ value }} in row ${{ line }} is not prologue, epilogue or main, so it was left out.`,
  'reversed-range': (line) => t`The end day in row ${{ line }} is before its start, so no duration was guessed.`,
  'bad-number': (line, value) => t`A number could not be read in row ${{ line }}: ${{ value }}.`,
  'unknown-type': (line, value) => t`The type ${{ value }} in row ${{ line }} is kept as a keyword. Choose what type the entry becomes above.`,
  'kept-for-later': (line, _value, column) => t`${{ column: column ?? t`A column` }} in row ${{ line }} is kept in the entry's research page; this import does not map it further.`,
  'image-file': (line, value) => t`The image file ${{ value }} in row ${{ line }} is named in the entry's research page; a standalone table import cannot read its image bytes.`,
  'long-description': (line) => t`A long description in row ${{ line }} is shown as an excerpt; its full text is kept in the research page.`,
  'aliases-truncated': (line, value) => t`The aliases ${{ value }} in row ${{ line }} are left out; an entry keeps at most ten.`,
};

export function mappingLossSentence(loss: { readonly code: string; readonly row?: number; readonly column?: string; readonly value?: string }): PreviewLoss {
  const line = loss.row ?? 0;
  const sentence = MAPPING_LOSSES[loss.code];
  return { message: sentence === undefined ? t`A required value is missing in row ${{ line }}.` : sentence(line, loss.value ?? '', loss.column) };
}

export function parseLosses(parse: TableParse): PreviewLoss[] {
  return parse.losses.map((loss) => {
    if (loss.code === 'unterminated-quote') return { message: t`A quoted cell that starts on line ${{ line: loss.line ?? 0 }} never closes; the text read so far is kept.` };
    if (loss.code === 'inconsistent-row') return { message: t`${plural({ count: loss.count ?? 0 }, { one: '# row has', other: '# rows have' })} a different number of cells from the first row.`, count: loss.count };
    return { message: t`The table could not be read completely.` };
  });
}

export function workbookLosses(cached: WorkbookLossCounts): PreviewLoss[] {
  const losses: PreviewLoss[] = [];
  if (cached.times > 0) losses.push({ message: t`${plural({ count: cached.times }, { one: '# date cell carries', other: '# date cells carry' })} a time of day, which this import does not keep.`, count: cached.times });
  if (cached.truncatedCells > 0) losses.push({ message: t`${plural({ count: cached.truncatedCells }, { one: '# cell is', other: '# cells are' })} cut at Excel's own character limit.`, count: cached.truncatedCells });
  return losses;
}

