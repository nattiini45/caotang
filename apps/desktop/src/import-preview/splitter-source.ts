/**
 * The splitter source (import-preview.md §2, import-core.md §5, issue #267): a reader's `ImportDocument` shown in the shared import
 * preview through `splitImport` (`@caotang/import-core`). The source turns the splitter's `Detected` into the rule chips, each chip
 * change into `SplitRules`, the dialog's manual splits into `SplitOverrides`, and the `SplitResult` into the dialog's plan: the
 * proposed tree, the ✂ markers with their reason, the counts, the losses, the sanity flags (a one-click fix where one is obvious)
 * and the splitter's notices as a report list. Every word the writer reads is a catalogue message; the splitter itself carries none
 * (its flags and notices are codes with data, and its title words come from `splitLabels`).
 *
 * The reader half stays outside: `read` turns the reader's own chips and options (an encoding, a paragraph mode, underline as
 * italics) into the document, and the source keeps the last document per reader key, so a rule chip re-runs only the splitter.
 *
 * This module is part of each reader's lazy chunk (text-source.ts, rtf-source.ts), never of the first load.
 *
 * The words, chips, rules and plan shaping live in `splitter-plan.ts`; this module is the reader-backed source that calls them.
 */
/* lingui-set comment="The import preview for a manuscript file (plain text, RTF): its rule chips, the reason each split is shown with, its checks and its notices. Interpolated values: count, level, name, unit, marker, title, words, expected, found, families, text, lines, file, label, chapter, number, targets, rest" */

import { plural, t } from '@lingui/core/macro';
import { splitImport, type ImportDocument, type SplitResult } from '@caotang/import-core';

import type {
  ImportPreviewSource,
  PreviewBlock,
  PreviewChip,
  PreviewLoss,
  PreviewNode,
  PreviewOption,
  PreviewPicture,
  PreviewPlan,
  PreviewReportList,
  PreviewSettings,
  ReviewInput,
  ScanExtra,
} from './model.js';
import { definedFields } from './shape.js';
import { chipsFromSplit, noticesList, planOfSplit, previewBlockOf, rulesFromSettings, splitLabels } from './splitter-plan.js';

/** The splitter's pure shaping, re-exported where readers and tests import it from the source module. */
export {
  SPLIT_CHIPS,
  chipsFromSplit,
  flagOf,
  lossOf,
  noticeText,
  planOfSplit,
  previewBlockOf,
  reasonText,
  rulesFromSettings,
  splitLabels,
  treeOf,
  withoutPictures,
} from './splitter-plan.js';

/** What a reader hands the splitter source. */
export interface SplitterSourceInput {
  readonly fileName: string;
  /** The reader's own chips (an encoding, a paragraph mode), drawn before the rule chips. A change re-reads the document. */
  readonly readerChips?: () => readonly PreviewChip[];
  /** The reader's own options (underline as italics, pictures). */
  readonly readerOptions?: () => readonly PreviewOption[];
  /** The document for these settings. Called again only when `readKey` changes. */
  readonly read: (settings: PreviewSettings) => ReaderDocument;
  /** What of the settings the document depends on (the reader chips and options), as one string. */
  readonly readKey: (settings: PreviewSettings) => string;
  /** Reads the file once, with a progress line and a cancel (import-preview.md §2). */
  readonly load?: ImportPreviewSource['load'];
  /** Reads the document for these settings off the main thread (#390); `read` then returns the cached result. */
  readonly prepare?: (settings: PreviewSettings, signal: AbortSignal) => Promise<void>;
  /** Whether the document for these settings is already read. */
  readonly prepared?: (settings: PreviewSettings) => boolean;
  /** Releases the reader (its Worker) when the preview closes. */
  readonly dispose?: () => void;
  /** The id of the reader option that brings the pictures in; off, the pictures leave the bodies and the report says so. */
  readonly picturesOption?: string;
  readonly pictures?: () => readonly PreviewPicture[];
  /** Text the reader kept out of the blocks that the injection scan must still read (RTF hidden text, link targets). */
  readonly scanExtra?: () => readonly ScanExtra[];
  /** Lists the reader adds to the report (the encoding it read the file as), with what the dialog hands a source that keeps something beside the document. */
  readonly report?: (plan: PreviewPlan, asked?: ReviewInput) => readonly PreviewReportList[];
}

/** A reader's document, with any loss the reader reports apart from the document's own (an encoding that does not fit). */
export interface ReaderDocument {
  readonly doc: ImportDocument;
  readonly losses?: readonly PreviewLoss[];
}

// ---------------------------------------------------------------------------------------------------------------------------
// The source
// ---------------------------------------------------------------------------------------------------------------------------

interface ReadState {
  readonly key: string;
  readonly reader: ReaderDocument;
  readonly blocks: readonly PreviewBlock[];
  /** The split with the default rules: what the chips offer. */
  readonly baseline: SplitResult;
}

/** A reader's document in the shared preview, split by `splitImport`. Import commits through `binder.importTree`. */
export function splitterPreviewSource(input: SplitterSourceInput): ImportPreviewSource {
  let state: ReadState | undefined;
  let last: { readonly result: SplitResult; readonly tree: readonly PreviewNode[] } | undefined;
  const labels = splitLabels();

  const stateFor = (settings: PreviewSettings): ReadState => {
    const key = input.readKey(settings);
    if (state?.key === key) return state;
    const reader = input.read(settings);
    state = { key, reader, blocks: reader.doc.blocks.map(previewBlockOf), baseline: splitImport(reader.doc, {}, { labels }) };
    return state;
  };
  const current = (): ReadState => state ?? stateFor({ chips: {}, options: {} });
  const picturesOn = (settings: PreviewSettings): boolean => input.picturesOption === undefined || settings.options[input.picturesOption] !== false;

  return {
    fileName: input.fileName,
    title: t`Import “${{ file: input.fileName }}”`,
    ...definedFields(input, ['load', 'prepare', 'prepared', 'dispose', 'pictures', 'picturesOption', 'scanExtra']),
    chips: () => [...(input.readerChips?.() ?? []), ...chipsFromSplit(current().baseline)],
    options: () => input.readerOptions?.() ?? [],
    plan: (settings, overrides) => {
      const read = stateFor(settings);
      const result = splitImport(read.reader.doc, rulesFromSettings(settings.chips, overrides), { labels });
      const plan = planOfSplit(result, read.blocks, { pictures: picturesOn(settings), ...(read.reader.losses === undefined ? {} : { losses: read.reader.losses }) });
      last = { result, tree: plan.tree };
      return plan;
    },
    metadata: () => {
      const meta = current().reader.doc.metadata ?? {};
      const title = last?.result.title?.text ?? meta.title;
      return { ...(title === undefined ? {} : { title }), ...definedFields(meta, ['author', 'language']) };
    },
    report: (plan, asked) => [...(input.report?.(plan, asked) ?? []), ...(last === undefined ? [] : noticesList(last.result, last.tree))],
    importLabel: (plan) => {
      const chapters = plan.counts.chapters;
      return plural(chapters, { one: 'Import # chapter', other: 'Import # chapters' });
    },
  };
}
