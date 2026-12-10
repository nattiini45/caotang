/** `export.compile` and `export.compileSelection` (exporter.md §2, §5): the whole manuscript and a part. */

import { err, ok, type CommandError, type Result } from './result.js';
import type {
  CommandDescriptor,
  ExportCompileParams,
  ExportCompileSelectionParams,
} from './command.js';
import {
  invalid,
  need,
  optionalNonBlankString,
  optionalString,
  refusing,
  requireDeclaredParams,
  requireNonBlankString,
  requireStringArray,
  showValue,
} from './params.js';
import { recipeNameMissing } from './recipe-names.js';

/* ------------------------------------------------------------------ *
 * §9 — export, deletion
 * ------------------------------------------------------------------ */

/**
 * The formats the exporter renders, so an unknown one is refused at `validate`. A copy of the exporter's own list, which the bus cannot
 * import; packages/exporter/test/export-formats.test.ts asserts the two are equal.
 */
export const EXPORT_FORMATS = [
  'md',
  'txt',
  'docx',
  'epub',
  'fountain',
  'fdx',
  'ink-json',
  'dialogue-csv',
  'shot-list-csv',
  'promptpack',
  // The coherence report. Two names, appended after the ten above (ten + two = twelve).
  'coherence-md',
  'coherence-json',
  // The spreadsheet variants of the dialogue table and the shot list, then the screenplay PDF (screenplay.md §5.3). Appended after the twelve above (fifteen).
  'dialogue-xlsx',
  'shot-list-xlsx',
  'pdf',
  // The storyboard's contact sheet (storyboard.md §6), appended as the sixteenth.
  'contact-sheet-pdf',
  // The comic PDF (comics.md §5), the seventeenth.
  'comic-pdf',
  // The timeline's exports (timeline.md §8): the table as CSV and XLSX, the drawn axis as SVG and PDF. Appended as the eighteenth to twenty-first.
  'timeline-csv',
  'timeline-xlsx',
  'timeline-svg',
  'timeline-pdf',
  // The comic's raster formats (comics.md §5), appended as the twenty-second and twenty-third. Only the app makes them; a Node host refuses.
  'cbz',
  'comic-epub',
  // The AV script's VO script (av-script.md §5), as CSV and as a spreadsheet. Appended as the twenty-fourth and twenty-fifth.
  'vo-script-csv',
  'vo-script-xlsx',
  // The AV script's reading formats (av-script.md §5): show notes, the transcript and the teleprompter. Appended as the twenty-sixth to twenty-eighth.
  'show-notes',
  'transcript-md',
  'teleprompter',
  // The AV script's captions and chapters (av-script.md §5). Appended as the twenty-ninth and thirtieth.
  'vtt',
  'chapters-json',
  // The web publish targets (web-publishing.md §3): the HTML article and the two feeds, appended as the last three.
  'html',
  'rss',
  'atom',
  // The AV script's podcast feed (av-script.md §5), appended last.
  'podcast-rss',
  // The manuscript's prose PDF (exporter.md §3), appended after the podcast feed.
  'prose-pdf',
] as const;

function exportFormatRefusal(format: string): Result<never, CommandError> | undefined {
  if ((EXPORT_FORMATS as readonly string[]).includes(format)) return undefined;
  // The wording is the exporter's own refusal (packages/exporter/src/errors.ts), so
  // a caller sees the same sentence whichever layer caught the format.
  return invalid(
    `${showValue(format)} is not an export format in this build. The formats are ${EXPORT_FORMATS.join(', ')}.`,
    `pass one of ${EXPORT_FORMATS.join(', ')}`,
    'format',
  );
}

export const exportCompile: CommandDescriptor<ExportCompileParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  // The whole manuscript: a scope field is refused (§9's two-row split), and a blank format names none.
  // A recipe the project does not hold is not-found here, with `recipe.delete`'s corrective text.
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('export.compile', params));
    const format = need(requireNonBlankString(p, 'format'));
    const refused = exportFormatRefusal(format);
    if (refused !== undefined) return refused;
    const recipeName = need(optionalNonBlankString(p, 'recipeName', {
      blankHint: 'omit it to compile the manuscript as it stands',
    }));
    if (recipeName !== undefined) {
      const missing = recipeNameMissing(snapshot, recipeName, 'recipeName');
      if (missing !== undefined) return err(missing);
    }
    const templateId = need(optionalString(p, 'templateId'));
    // A prompt pack needs a vendor template (exporter.md §5); the bus cannot list them, so it refuses only a pack naming neither one nor a recipe.
    if (format === 'promptpack' && templateId === undefined && recipeName === undefined) {
      return invalid(
        'a prompt pack is written for one vendor template, and this compile names none',
        'name the vendor template in templateId, or name a recipe that names one',
        'templateId',
      );
    }
    return ok({
      format,
      ...(recipeName === undefined ? {} : { recipeName }),
      ...(templateId === undefined ? {} : { templateId }),
    });
  }),
};

export const exportCompileSelection: CommandDescriptor<ExportCompileSelectionParams> = {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  // A part: the nodes named; `recipeName` lends its options, not its selection.
  validate: refusing((params, snapshot) => {
    const p = need(requireDeclaredParams('export.compileSelection', params));
    const includeRootIds = need(requireStringArray(p, 'includeRootIds'));
    if (includeRootIds.length === 0) {
      return invalid(
        'params.includeRootIds must name at least one node',
        'to compile the whole manuscript, use export.compile { format } instead',
        'includeRootIds',
      );
    }
    const format = need(requireNonBlankString(p, 'format'));
    const refused = exportFormatRefusal(format);
    if (refused !== undefined) return refused;
    const templateId = need(optionalString(p, 'templateId'));
    const recipeName = need(optionalNonBlankString(p, 'recipeName', {
      blankHint: 'omit it to export the part with no recipe',
    }));
    if (recipeName !== undefined) {
      const missing = recipeNameMissing(snapshot, recipeName, 'recipeName');
      if (missing !== undefined) return err(missing);
    }
    // The same shape refusal as export.compile's (above): a part's prompt pack names a vendor template, in templateId or through a recipe,
    // and the apply would refuse one that names neither.
    if (format === 'promptpack' && templateId === undefined && recipeName === undefined) {
      return invalid(
        'a prompt pack is written for one vendor template, and this compile names none',
        'name the vendor template in templateId, or name a recipe that names one',
        'templateId',
      );
    }
    return ok({
      includeRootIds,
      format,
      ...(templateId === undefined ? {} : { templateId }),
      ...(recipeName === undefined ? {} : { recipeName }),
    });
  }),
};
