/**
 * The media-track compile recipes — [media-track.md §1, the one-source compile](../../../docs/architecture/media-track.md), with
 * [screenplay.md §5](../../../docs/architecture/screenplay.md), [dialogue-narrative.md §4](../../../docs/architecture/dialogue-narrative.md),
 * [storyboard.md §6](../../../docs/architecture/storyboard.md) and [video-prompt-pack.md §5](../../../docs/architecture/video-prompt-pack.md)
 * as the specs for what each format writes.
 *
 * One project, many outputs: each media format is a recipe over one package's renderer. The renderers stay in
 * their packages. The recipes in `media/` do the work the exporter owns: each takes the binder selection, reads only the kind
 * of node the format compiles, calls the renderer, applies the gate the spec states, and names the files. The
 * exporter's pipeline is the same one the prose formats use, select → flatten → render → emit, so a media compile
 * writes its log row, its undo and its refusals the same way.
 *
 * Every renderer called here is pure and synchronous. So a media compile runs in the synchronous half of the
 * pipeline, and a gate that refuses throws before anything is reserved. The bus reports that refusal as the
 * port's error, with nothing written and no undo group (exporter.md §2; store/commands.ts `ExportCommandPort`).
 *
 * The PDFs, the spreadsheets and the comic rasters are drawn later. Their page plans and gates run here, so a refusal and the
 * log row's counts are known in the plan; the drawing waits for the fonts and the pictures, so each such file carries a `bytes`
 * render that the queue runs, as it runs the DOCX and EPUB renderers.
 */

import type { MediaFormat } from './types.js';
import { comicCbzOutput, comicEpubOutput, comicPdfOutput } from './media/comic.js';
import { dialogueCsvOutput, dialogueXlsxOutput, inkJsonOutput } from './media/dialogue.js';
import { chaptersJsonOutput, podcastRssOutput, showNotesOutput, teleprompterOutput, transcriptOutput, voScriptCsvOutput, voScriptXlsxOutput, vttOutput } from './media/av.js';
import { coherenceReportOutput } from './media/report.js';
import { fdxOutput, fountainOutput, pdfOutput } from './media/screenplay.js';
import type { MediaOutput, MediaRequest } from './media/shared.js';
import { contactSheetOutput, promptPackOutput, shotListOutput, shotListXlsxOutput } from './media/shots.js';
import { timelineCsvOutput, timelinePdfOutput, timelineSvgOutput, timelineXlsxOutput } from './media/timeline.js';

export type { MediaFile, MediaOutput, MediaRequest } from './media/shared.js';
export { dialogueCsv, dialogueYarnCsv, inkJsonFileName } from './media/dialogue.js';
export { CONTACT_SHEET_HEADER } from './media/shots.js';

/** Each media format's recipe. */
const MEDIA_RENDERERS: Readonly<Record<MediaFormat, (request: MediaRequest) => MediaOutput>> = {
  fountain: fountainOutput,
  fdx: fdxOutput,
  pdf: pdfOutput,
  'ink-json': inkJsonOutput,
  'dialogue-csv': dialogueCsvOutput,
  'dialogue-xlsx': dialogueXlsxOutput,
  'shot-list-csv': shotListOutput,
  'shot-list-xlsx': shotListXlsxOutput,
  'contact-sheet-pdf': contactSheetOutput,
  promptpack: promptPackOutput,
  'comic-pdf': comicPdfOutput,
  cbz: comicCbzOutput,
  'comic-epub': comicEpubOutput,
  'coherence-md': coherenceReportOutput,
  'coherence-json': coherenceReportOutput,
  'timeline-csv': timelineCsvOutput,
  'timeline-xlsx': timelineXlsxOutput,
  'timeline-svg': timelineSvgOutput,
  'timeline-pdf': timelinePdfOutput,
  'vo-script-csv': voScriptCsvOutput,
  'vo-script-xlsx': voScriptXlsxOutput,
  'show-notes': showNotesOutput,
  'transcript-md': transcriptOutput,
  teleprompter: teleprompterOutput,
  vtt: vttOutput,
  'chapters-json': chaptersJsonOutput,
  'podcast-rss': podcastRssOutput,
};

/**
 * Compiles one media format. Pure, and synchronous: a gate that refuses throws {@link MediaRefusedError}
 * with every reason it found, and writes nothing.
 */
export function renderMedia(request: MediaRequest): MediaOutput {
  return MEDIA_RENDERERS[request.format](request);
}
