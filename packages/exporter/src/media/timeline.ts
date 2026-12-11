/**
 * The timeline formats: CSV, XLSX, SVG and PDF (timeline.md §8).
 */

import { MediaRefusedError } from '../errors.js';
import { timelineCsv, timelineTable, type TimelineTable, type TimelineTableInput } from '../render-timeline-csv.js';
import { timelineSheet } from '../render-timeline-xlsx.js';
import { renderTimelineSvg } from '../render-timeline-svg.js';
import { bytesFile, definedOf, mediaOutput, textFile, xlsxFile, type MediaCounts, type MediaOutput, type MediaRequest } from './shared.js';

/** The four renderers' shared input, from the request: the state, the selection and the project language. */
function timelineInputOf(request: MediaRequest): TimelineTableInput & { readonly language?: string } {
  return {
    state: request.state,
    includeRootIds: request.includeRootIds,
    ...(request.language === undefined ? {} : { language: request.language }),
  };
}

/**
 * The gate every timeline format shares: a selection with no scene has no timeline to write. A table that passes it is counted a
 * block and a scene per row, and its scenes' measure as its words.
 */
function timelineGate(format: string, table: TimelineTable): MediaCounts {
  if (table.rows.length === 0) {
    throw new MediaRefusedError(format, ['the selection holds no scene, so there is no timeline to write']);
  }
  const words = table.model.items.filter((item) => item.kind === 'scene').reduce((sum, item) => sum + item.measure, 0);
  return { blocks: table.rows.length, scenes: table.rows.length, words };
}

/** `timeline-csv` (timeline.md §8): one row per scene in canonical logical order, guarded against formulas. */
export function timelineCsvOutput(request: MediaRequest): MediaOutput {
  const table = timelineTable(timelineInputOf(request));
  const counts = timelineGate('timeline-csv', table);
  return mediaOutput([textFile(request, `${request.base} (timeline).csv`, timelineCsv(table))], [...table.notes], counts);
}

/** `timeline-xlsx` (timeline.md §8): the CSV's rows through the one workbook writer, days as number cells. */
export function timelineXlsxOutput(request: MediaRequest): MediaOutput {
  const { sheet, table, notes } = timelineSheet(timelineInputOf(request), request.title);
  const counts = timelineGate('timeline-xlsx', table);
  return mediaOutput([xlsxFile(`${request.base} (timeline).xlsx`, sheet)], notes, counts);
}

/** `timeline-svg` (timeline.md §8): the drawn axis as a text SVG, in the project language's direction. */
export function timelineSvgOutput(request: MediaRequest): MediaOutput {
  const output = renderTimelineSvg(timelineInputOf(request));
  if (output.chips === 0) {
    throw new MediaRefusedError('timeline-svg', ['the selection holds no scene, so there is no timeline to draw']);
  }
  return mediaOutput([textFile(request, `${request.base} (timeline).svg`, output.svg)], [...output.notes], { blocks: output.chips, scenes: output.chips });
}

/**
 * `timeline-pdf` (timeline.md §8): the paginated landscape PDF. The plan runs here, so a selection with no scene
 * refuses before anything is reserved; the drawing — and the font it needs — waits for the file's render.
 */
export function timelinePdfOutput(request: MediaRequest): MediaOutput {
  const input = timelineInputOf(request);
  const table = timelineTable(input);
  const counts = timelineGate('timeline-pdf', table);
  const pageSize = request.pageSize ?? 'A4';
  const notes = [...table.notes];
  // Pictures are read only when the recipe asks, and a compile with no way to read them says so instead of drawing frames.
  const readAsset = request.readAsset;
  const thumbnails =
    request.timelinePictures === true && readAsset !== undefined ? { readAsset, process: request.processPicture } : undefined;
  if (request.timelinePictures === true && readAsset === undefined) {
    notes.push('timeline PDF: this compile cannot read the pictures, so no thumbnails are drawn');
  }
  const file = bytesFile(request, `${request.base} (timeline).pdf`, async () => {
    const { drawTimelinePdf } = await import('../render-timeline-pdf.js');
    const drawn = await drawTimelinePdf({
      ...input,
      title: request.title,
      ...(request.author === '' ? {} : { author: request.author }),
      at: new Date(request.at ?? Date.now()),
      pageSize,
      ...(thumbnails === undefined ? {} : { thumbnails }),
      ...definedOf(request, ['loadFallbackFont', 'loadEmojiFont', 'loadArabicFont', 'loadHebrewFont', 'loadIndicFonts']),
    });
    return { contents: drawn.contents, notes: drawn.notes };
  });
  return mediaOutput([file], notes, counts);
}
