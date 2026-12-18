/**
 * `export.compile` and `export.compileSelection` (exporter.md §2, §5): the whole manuscript and a part.
 *
 * §9 splits export into two rows on purpose — one tool for the whole manuscript, one for a part — so
 * neither command carries a scope field the other means. Both descriptors are pure validators over the
 * format list, recipe names and the snapshot; the compile itself is the exporter's, applied by the store.
 */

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
 * The export format list, checked here so an unknown format is refused at
 * `validate`, before any apply is asked to compile it. The bus cannot import the
 * exporter, so this is a copy of the exporter's own `EXPORT_FORMATS` (in
 * packages/exporter/src/types.ts), and the exporter's test
 * (packages/exporter/test/export-formats.test.ts) imports this copy and asserts it
 * equals the exporter's. So every value this list accepts is one the exporter
 * renders. It is the prose formats (md, txt, docx, epub) and the media-track
 * formats the exporter ships (exporter.md §5, one-source compile): the screenplay
 * Fountain and FDX, the dialogue table and compiled Ink, the shot list, the
 * video prompt pack and the coherence report, with the dialogue table and the shot
 * list also as spreadsheets, the screenplay PDF and the storyboard contact sheet.
 * The list says what is compiled, not what is planned.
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
  'pdf', // screenplay.md §5.3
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

/** A non-blank `format` the exporter renders, refused in the exporter's own words (packages/exporter/src/errors.ts). */
function requireFormat(p: Record<string, unknown>): Result<string, CommandError> {
  const format = need(requireNonBlankString(p, 'format'));
  if ((EXPORT_FORMATS as readonly string[]).includes(format)) return ok(format);
  // The wording is the exporter's own refusal (packages/exporter/src/errors.ts), so
  // a caller sees the same sentence whichever layer caught the format.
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
 * A prompt pack is written for one vendor template (exporter.md §5). The bus cannot list the installed templates (the video prompt
 * pack holds them, and the bus imports nothing), and its validation snapshot holds no recipe template, so the harness checks the id
 * against the list, with the recipe's template, before the card. Here only the shape the bus can see is refused: a pack that names
 * neither a template nor a recipe, which the apply would refuse as well.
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
  // **The whole manuscript** — no scope field is declared,
  // and a scope field the caller passes (`includeRootIds`, `selection`) is
  // **refused**, not dropped as an `ok` carrying `format` alone. A
  // caller reaching for a scope field here is expressing an intent this name
  // cannot mean, and the refusal says so in one round trip instead of compiling
  // the whole manuscript for a request about a part of it — which is the one
  // outcome §9's two-row split exists to prevent.
  // Shape only. exporter.md §2's format enum joins the media track post-v0.1,
  // so the enum is the exporter's — but **"any string" is not the same claim as
  // "any non-blank string"**: `format: ''` and `format: '   '` name no format at
  // all, and the sibling `recipeName` one line below refuses a blank too. No enum
  // choice makes an empty format meaningful.
  // A recipe name is checked here too: a name the project does not hold is not-found at validate, before the exporter
  // would refuse it at apply, so the refusal comes back with the same corrective text as `recipe.delete`'s.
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
  // **A part** — the sibling of `export.compile` above,
  // split by scope so neither call can mean the other.
  // `recipeName` supplies the options a part compiles with, so the dialog's title page, contents and author apply to a
  // single item. The recipe's own selection is not read: the part is the nodes it names.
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
