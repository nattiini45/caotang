/** `export.compile` and `export.compileSelection` (exporter.md §2, §5): the whole manuscript and a part. */

import { err, ok, type CommandError, type Result } from './result.js';
import type { ExportCompileParams, ExportCompileSelectionParams, ValidationSnapshot } from './command.js';
import {
  invalid,
  need,
  optionalNonBlankString,
  optionalString,
  defineCommand,
  requireNonBlankString,
  requireStringArray,
  showValue,
} from './params.js';
import { recipeNameMissing } from './recipe-names.js';

/**
 * The formats the exporter renders, so an unknown one is refused at `validate`: a copy of the exporter's own list, which the bus cannot
 * import, and packages/exporter/test/export-formats.test.ts asserts the two are equal. A new format is appended (exporter.md §2).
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
  'coherence-md', // coherence report
  'coherence-json',
  'dialogue-xlsx',
  'shot-list-xlsx',
  'pdf', // screenplay.md §5.3
  'contact-sheet-pdf', // storyboard.md §6
  'comic-pdf', // comics.md §5
  'timeline-csv', // timeline.md §8
  'timeline-xlsx',
  'timeline-svg',
  'timeline-pdf',
  'cbz', // comics.md §5; only the app makes the raster formats, a Node host refuses
  'comic-epub',
  'vo-script-csv', // av-script.md §5
  'vo-script-xlsx',
  'show-notes',
  'transcript-md',
  'teleprompter',
  'vtt',
  'chapters-json',
  'html', // web-publishing.md §3
  'rss',
  'atom',
  'podcast-rss', // av-script.md §5
  'prose-pdf', // exporter.md §3
] as const;

/** A non-blank `format` the exporter renders, refused in the exporter's own words (packages/exporter/src/errors.ts). */
function requireFormat(p: Record<string, unknown>): Result<string, CommandError> {
  const format = need(requireNonBlankString(p, 'format'));
  if ((EXPORT_FORMATS as readonly string[]).includes(format)) return ok(format);
  return invalid(
    `${showValue(format)} is not an export format in this build. The formats are ${EXPORT_FORMATS.join(', ')}.`,
    `pass one of ${EXPORT_FORMATS.join(', ')}`,
    'format',
  );
}

/** An optional `recipeName` the project holds; a missing one is not-found, with `recipe.delete`'s corrective text. */
function optionalRecipe(snapshot: ValidationSnapshot, p: Record<string, unknown>, blankHint: string): Result<string | undefined, CommandError> {
  const recipeName = need(optionalNonBlankString(p, 'recipeName', { blankHint }));
  const missing = recipeName === undefined ? undefined : recipeNameMissing(snapshot, recipeName, 'recipeName');
  return missing === undefined ? ok(recipeName) : err(missing);
}

/**
 * A prompt pack is written for one vendor template (exporter.md §5); the bus cannot list them, so it refuses only a pack naming neither a
 * template nor a recipe, which the apply would refuse.
 */
function promptPackTemplate(format: string, templateId: string | undefined, recipeName: string | undefined): Result<void, CommandError> {
  if (format !== 'promptpack' || templateId !== undefined || recipeName !== undefined) return ok(undefined);
  return invalid(
    'a prompt pack is written for one vendor template, and this compile names none',
    'name the vendor template in templateId, or name a recipe that names one',
    'templateId',
  );
}

export const exportCompile = defineCommand<ExportCompileParams>('export.compile', {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  // The whole manuscript: a scope field is refused (§9's two-row split), and a blank format names none.
  // A recipe the project does not hold is not-found here, with `recipe.delete`'s corrective text.
  params: ['format', 'recipeName', 'templateId'],
  validate: (p, snapshot) => {
    const format = need(requireFormat(p));
    const recipeName = need(optionalRecipe(snapshot, p, 'omit it to compile the manuscript as it stands'));
    const templateId = need(optionalString(p, 'templateId'));
    need(promptPackTemplate(format, templateId, recipeName));
    return ok({
      format,
      ...(recipeName === undefined ? {} : { recipeName }),
      ...(templateId === undefined ? {} : { templateId }),
    });
  },
});

export const exportCompileSelection = defineCommand<ExportCompileSelectionParams>('export.compileSelection', {
  mutates: 'project',
  agentRisk: 'write-confirm',
  undo: 'compensable',
  // A part: the nodes named; `recipeName` lends its options, not its selection.
  params: ['includeRootIds', 'format', 'templateId', 'recipeName'],
  validate: (p, snapshot) => {
    const includeRootIds = need(requireStringArray(p, 'includeRootIds'));
    if (includeRootIds.length === 0) {
      return invalid(
        'params.includeRootIds must name at least one node',
        'to compile the whole manuscript, use export.compile { format } instead',
        'includeRootIds',
      );
    }
    const format = need(requireFormat(p));
    const templateId = need(optionalString(p, 'templateId'));
    const recipeName = need(optionalRecipe(snapshot, p, 'omit it to export the part with no recipe'));
    need(promptPackTemplate(format, templateId, recipeName));
    return ok({
      includeRootIds,
      format,
      ...(templateId === undefined ? {} : { templateId }),
      ...(recipeName === undefined ? {} : { recipeName }),
    });
  },
});
