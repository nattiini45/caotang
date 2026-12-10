/**
 * The timeline formats: CSV, XLSX, SVG and PDF (timeline.md §8).
 */

import { PDF_MIME } from '@caotang/screenplay';

import { MediaRefusedError } from '../errors.js';
import { timelineCsv, timelineTable, type TimelineTable, type TimelineTableInput } from '../render-timeline-csv.js';
import { timelineSheet } from '../render-timeline-xlsx.js';
import { renderTimelineSvg, SVG_MIME } from '../render-timeline-svg.js';
import { type MediaRequest, type MediaOutput, CSV_MIME, xlsxFile } from './shared.js';

/** The four renderers' shared input, from the request: the state, the selection and the project language. */
function timelineInputOf(request: MediaRequest): TimelineTableInput & { readonly language?: string } {
  return {
    state: request.state,
    includeRootIds: request.includeRootIds,
    ...(request.language === undefined ? {} : { language: request.language }),
  };
}

/** The gate every timeline format shares: a selection with no scene has no timeline to write. */
function timelineGate(format: string, table: TimelineTable): void {
  if (table.rows.length === 0) {
    throw new MediaRefusedError(format, ['the selection holds no scene, so there is no timeline to write']);
  }
}

/** `timeline-csv` (timeline.md §8): one row per scene in canonical logical order, guarded against formulas. */
export function timelineCsvOutput(request: MediaRequest): MediaOutput {
  const table = timelineTable(timelineInputOf(request));
  timelineGate('timeline-csv', table);
  return {
    files: [{ name: `${request.base} (timeline).csv`, mimeType: CSV_MIME, text: timelineCsv(table) }],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.rows.length,
    wordCount: table.model.items.filter((item) => item.kind === 'scene').reduce((sum, item) => sum + item.measure, 0),
    skippedDocs: [],
    notes: [...table.notes],
  };
}

/** `timeline-xlsx` (timeline.md §8): the CSV's rows through the one workbook writer, days as number cells. */
export function timelineXlsxOutput(request: MediaRequest): MediaOutput {
  const { sheet, table, notes } = timelineSheet(timelineInputOf(request), request.title);
  timelineGate('timeline-xlsx', table);
  return {
    files: [xlsxFile(`${request.base} (timeline).xlsx`, sheet)],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.rows.length,
    wordCount: table.model.items.filter((item) => item.kind === 'scene').reduce((sum, item) => sum + item.measure, 0),
    skippedDocs: [],
    notes,
  };
}

/** `timeline-svg` (timeline.md §8): the drawn axis as a text SVG, in the project language's direction. */
export function timelineSvgOutput(request: MediaRequest): MediaOutput {
  const output = renderTimelineSvg(timelineInputOf(request));
  if (output.chips === 0) {
    throw new MediaRefusedError('timeline-svg', ['the selection holds no scene, so there is no timeline to draw']);
  }
  return {
    files: [{ name: `${request.base} (timeline).svg`, mimeType: SVG_MIME, text: output.svg }],
    blockCount: output.chips,
    chapterCount: 0,
    sceneCount: output.chips,
    wordCount: 0,
    skippedDocs: [],
    notes: [...output.notes],
  };
}

/**
 * `timeline-pdf` (timeline.md §8): the paginated landscape PDF. The plan runs here, so a selection with no scene
 * refuses before anything is reserved; the drawing — and the font it needs — waits for the file's render.
 */
export function timelinePdfOutput(request: MediaRequest): MediaOutput {
  const table = timelineTable(timelineInputOf(request));
  timelineGate('timeline-pdf', table);
  const input = timelineInputOf(request);
  const pageSize = request.pageSize ?? 'A4';
  const notes = [...table.notes];
  // Pictures are read only when the recipe asks, and a compile with no way to read them says so instead of drawing frames.
  const readAsset = request.readAsset;
  const thumbnails =
    request.timelinePictures === true && readAsset !== undefined ? { readAsset, process: request.processPicture } : undefined;
  if (request.timelinePictures === true && readAsset === undefined) {
    notes.push('timeline PDF: this compile cannot read the pictures, so no thumbnails are drawn');
  }
  return {
    files: [
      {
        name: `${request.base} (timeline).pdf`,
        mimeType: PDF_MIME,
        bytes: async () => {
          const { drawTimelinePdf } = await import('../render-timeline-pdf.js');
          const drawn = await drawTimelinePdf({
            ...input,
            title: request.title,
            ...(request.author === '' ? {} : { author: request.author }),
            at: new Date(request.at ?? Date.now()),
            pageSize,
            ...(thumbnails === undefined ? {} : { thumbnails }),
            ...(request.loadFallbackFont === undefined ? {} : { loadFallbackFont: request.loadFallbackFont }),
            ...(request.loadEmojiFont === undefined ? {} : { loadEmojiFont: request.loadEmojiFont }),
            ...(request.loadArabicFont === undefined ? {} : { loadArabicFont: request.loadArabicFont }),
            ...(request.loadHebrewFont === undefined ? {} : { loadHebrewFont: request.loadHebrewFont }),
            ...(request.loadIndicFonts === undefined ? {} : { loadIndicFonts: request.loadIndicFonts }),
          });
          return { contents: drawn.contents, notes: drawn.notes };
        },
      },
    ],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.rows.length,
    wordCount: table.model.items.filter((item) => item.kind === 'scene').reduce((sum, item) => sum + item.measure, 0),
    skippedDocs: [],
    notes,
  };
}
