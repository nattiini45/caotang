/**
 * The game-narrative formats: compiled Ink and the dialogue table (dialogue-narrative.md §4, §6).
 */

import { TABLE_COLUMNS, exportCsv, exportInkJson, isDialogueNodeType, readDialogueMeta, toCsv, toYarnCsv, type DialogueSource, type EngineTarget, type TableRow } from '@caotang/dialogue';
import { countBody, getBody, type ProjectState, type TreeNode } from '@caotang/store';
import { guardFormula } from '@caotang/storyboard';

import { MediaRefusedError } from '../errors.js';
import { prepareSheet, type XlsxCell } from '../render-xlsx.js';
import { fileStem } from '../template.js';
import { type MediaRequest, type MediaOutput, type MediaFile, JSON_MIME, CSV_MIME, selectedNodes, withDistinctNames, xlsxFile } from './shared.js';

/** The dialogue containers a selection covers, in binder order. */
function dialogueContainers(request: MediaRequest): TreeNode[] {
  return selectedNodes(request.state, request.includeRootIds).filter((node) => isDialogueNodeType(node.type));
}

/** An engine target in the words the compile log uses (the Inspector's labels, dialogue-narrative.md §2.1). */
const TARGET_WORDS: Readonly<Record<EngineTarget, string>> = {
  'ink-json': 'Ink, compiled to JSON',
  'yarn-csv': 'the Yarn string table',
  'generic-csv': 'a CSV table for any engine',
};

/**
 * The file name of one compiled story: `<title>.ink.json`, or `<title>.<locale>.ink.json` when the container sets its own
 * locale (`locBaseline`), so stories written in different languages sit side by side. A container with no locale of its own
 * keeps the plain name: the project's language names no file.
 */
export function inkJsonFileName(title: string, locBaseline: string | undefined): string {
  const locale = locBaseline === undefined || locBaseline.trim() === '' ? '' : fileStem(locBaseline);
  return locale === '' ? `${fileStem(title)}.ink.json` : `${fileStem(title)}.${locale}.ink.json`;
}

/**
 * One compiled story per container (`<title>.ink.json`, with the container's locale in the name when it sets one). The gate
 * is the spec's: a container whose body does not compile with zero errors refuses the whole compile, and every such
 * container is named. Warnings do not block; they are carried into the log verbatim. The compiled JSON is inkjs's own: an
 * engine target or a locale never changes it. A container whose engine target is a table is still compiled, because the
 * recipe carries the truth (§2.1), and the log says so.
 */
export function inkJsonOutput(request: MediaRequest): MediaOutput {
  const containers = dialogueContainers(request);
  if (containers.length === 0) {
    throw new MediaRefusedError('ink-json', ['the selection holds no dialogue container, so there is no Ink story to compile']);
  }
  const reasons: string[] = [];
  const files: MediaFile[] = [];
  const notes: string[] = [];
  let words = 0;
  for (const node of containers) {
    const body = getBody(request.state, node.id);
    const read = readDialogueMeta(node.dialogue);
    const compiled = exportInkJson(node.id, body);
    if (!compiled.ok) {
      reasons.push(`"${node.title}" does not compile: ${compiled.errors.map((error) => error.text).join(' ')}`);
      continue;
    }
    files.push({ name: inkJsonFileName(node.title, read.meta.locBaseline), mimeType: JSON_MIME, text: compiled.json });
    notes.push(...read.notes.map((note) => `"${node.title}": ${note}`));
    const target = read.meta.engineTarget;
    if (target !== undefined && target !== 'ink-json') {
      notes.push(`"${node.title}": its engine target is ${TARGET_WORDS[target]}; this compile writes the Ink story, as it was asked to`);
    }
    notes.push(...compiled.notes.map((warning) => `ink warning in "${node.title}": ${warning}`));
    words += countBody(body).words;
  }
  if (reasons.length > 0) throw new MediaRefusedError('ink-json', reasons);
  return {
    files: withDistinctNames(files),
    blockCount: files.length,
    chapterCount: 0,
    sceneCount: containers.length,
    wordCount: words,
    skippedDocs: [],
    notes,
  };
}

/**
 * The dialogue table's CSV: the table's own writer (`toCsv`, dialogue table.ts) over the rows, with the formula guard the
 * shot list and the prompt pack apply to their text cells. The table's writer quotes but does not guard, and its text
 * comes from manuscript and imported Ink, so the guard is applied here, to the speaker, the text and the context. The
 * line id is not guarded: the parser admits only ids of the minted `l_` form, and none of them opens with a trigger. The
 * `locale` column follows §6's five: each row's locale, the container's `locBaseline` or the project's language. Both are
 * read from the project file, where a hand edit can put any non-empty string, so the locale is guarded too.
 */
export function dialogueCsv(rows: readonly TableRow[]): string {
  return toCsv(
    rows.map((row) => ({
      ...row,
      speaker: guardFormula(row.speaker),
      text: guardFormula(row.text),
      context: guardFormula(row.context),
      locale: guardFormula(row.locale),
    })),
    { includeLocale: true },
  );
}

/** The dialogue table's rows, checked against the spec's gate, with the counts and notes its log row carries. */
interface DialogueTable {
  readonly rows: readonly TableRow[];
  readonly containerCount: number;
  readonly words: number;
  readonly notes: readonly string[];
  readonly yarnIds: ReadonlySet<string>;
  readonly titles: ReadonlyMap<string, string>;
  readonly limit: number | null | undefined;
  readonly inkTargetNotes: readonly string[];
}

/**
 * The Yarn Spinner strings file for the rows of `yarn-csv` containers (`toYarnCsv`, dialogue table.ts), with the same formula
 * guard on the cells that come from hand-editable strings: the language (the locale), the text, the file and the comment. The
 * guard is for a spreadsheet that opens the file. The `lock` hash is taken before the guard, from the text Yarn itself would hash. The id and node cells are left unguarded on purpose: only minted `l_` ids and
 * identifier-syntax knot names parse, so neither can start with a trigger character. The apostrophe is written into the cell: in the text it starts the line's
 * content (a known limit in the changelog and the guide); in the language it changes the locale code; in the file and the
 * comment it stays in the metadata.
 */
export function dialogueYarnCsv(rows: readonly TableRow[], titleOf: (containerId: string) => string): string {
  return toYarnCsv(rows, { fileOf: titleOf, cell: guardFormula });
}

/** The project's language, the locale of a container that sets none (dialogue-narrative.md §2.1). */
function projectLocale(state: ProjectState): string {
  return state.manifest.project.language?.trim() ?? '';
}

/**
 * The dialogue table as RFC 4180 CSV, one row per speakable line and choice label (dialogue-narrative.md §6).
 * The gate is the spec's: every row has a line id and no id is used twice. Ids are minted in the Ink text by
 * the dialogue tools, never here, so a table with an unkeyed row is refused and the rows are named.
 *
 * Each container's engine target picks the file its rows go to. A `yarn-csv` container's rows go to a Yarn Spinner strings
 * file, `<base> (dialogue, Yarn).csv`. Every other container's rows, with the `generic-csv` target, the `ink-json` target or
 * none, go to the dialogue table, `<base> (dialogue).csv`. A selection that holds both kinds writes both files. Every row
 * carries its locale: the container's `locBaseline`, else the project's language.
 */
function dialogueTable(request: MediaRequest, format: 'dialogue-csv' | 'dialogue-xlsx'): DialogueTable {
  const containers = dialogueContainers(request);
  if (containers.length === 0) {
    throw new MediaRefusedError(format, ['the selection holds no dialogue container, so there is no table to write']);
  }
  const limit = request.charLimit;
  if (limit !== undefined && limit !== null && (!Number.isInteger(limit) || limit < 1)) {
    throw new MediaRefusedError(format, [`the character limit must be a whole number above zero, got ${String(limit)}`]);
  }
  // Each container's own settings (its default speaker, its locale, its engine target) are read here. A setting the reader
  // cannot use is dropped by it and reported in the compile's notes.
  const reads = containers.map((node) => readDialogueMeta(node.dialogue));
  const sources: DialogueSource[] = containers.map((node, i) => ({
    id: node.id,
    title: node.title,
    body: getBody(request.state, node.id),
    meta: reads[i]?.meta ?? {},
  }));
  const locale = projectLocale(request.state);
  const table = exportCsv(sources, { entries: request.state.manifest.codex ?? [], charLimit: limit ?? null, locale });
  const titles = new Map(containers.map((node) => [node.id, node.title] as const));
  if (!table.ok) {
    throw new MediaRefusedError(format, [
      ...table.missing.map((row) => `"${titles.get(row.container) ?? row.container}" line ${row.line} has no line id`),
      ...table.duplicates.map((id) => `line id ${id} is on more than one line`),
    ]);
  }
  const yarnIds = new Set(containers.filter((_, i) => reads[i]?.meta.engineTarget === 'yarn-csv').map((node) => node.id));
  const notes = reads.flatMap((read, i) => read.notes.map((note) => `"${containers[i]?.title ?? ''}": ${note}`));
  if (table.rows.some((row) => row.locale === '')) {
    notes.push('a container has no locale and the project has no language, so its rows have an empty locale');
  }
  return {
    rows: table.rows,
    containerCount: containers.length,
    words: table.rows.reduce((sum, row) => sum + countBody(row.text).words, 0),
    notes,
    yarnIds,
    titles,
    limit,
    inkTargetNotes: containers.flatMap((node, i) =>
      reads[i]?.meta.engineTarget === 'ink-json'
        ? [`"${node.title}": its engine target is ${TARGET_WORDS['ink-json']}; its lines are in the dialogue table, as this compile asks`]
        : [],
    ),
  };
}

/**
 * The dialogue table as RFC 4180 CSV, one row per speakable line and choice label (dialogue-narrative.md §6). Each container's
 * engine target picks the file its rows go to: a `yarn-csv` container's rows go to a Yarn Spinner strings file,
 * `<base> (dialogue, Yarn).csv`, and every other container's rows to the dialogue table, `<base> (dialogue).csv`. A selection
 * that holds both kinds writes both files. Every row carries its locale.
 */
export function dialogueCsvOutput(request: MediaRequest): MediaOutput {
  const table = dialogueTable(request, 'dialogue-csv');
  const { yarnIds, titles, limit } = table;
  const yarnRows = table.rows.filter((row) => yarnIds.has(row.container));
  const tableRows = table.rows.filter((row) => !yarnIds.has(row.container));
  const files: MediaFile[] = [];
  if (yarnIds.size < table.containerCount) {
    files.push({ name: `${request.base} (dialogue).csv`, mimeType: CSV_MIME, text: dialogueCsv(tableRows) });
  }
  if (yarnIds.size > 0) {
    files.push({
      name: `${request.base} (dialogue, Yarn).csv`,
      mimeType: CSV_MIME,
      text: dialogueYarnCsv(yarnRows, (id) => titles.get(id) ?? id),
    });
  }
  const notes = [...table.notes, ...table.inkTargetNotes];
  if (yarnIds.size > 0 && limit !== undefined && limit !== null) {
    notes.push('the Yarn strings file has no character limit column, so the limit is not in it');
  }
  return {
    files,
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.containerCount,
    wordCount: table.words,
    skippedDocs: [],
    notes,
  };
}

/**
 * The dialogue table as a spreadsheet: the CSV's columns and rows, in one sheet (dialogue-narrative.md §4, the XLSX at the
 * spreadsheet gate). The character limit is a number cell. The text is written as typed: a spreadsheet does not evaluate a
 * text cell, so it needs no apostrophe.
 */
export function dialogueXlsxOutput(request: MediaRequest): MediaOutput {
  const table = dialogueTable(request, 'dialogue-xlsx');
  const rows: XlsxCell[][] = table.rows.map((row) => [row.lineId, row.speaker, row.text, row.context, row.charLimit, row.locale]);
  const prepared = prepareSheet({ name: 'Dialogue', title: `${request.title} (dialogue)`, columns: [...TABLE_COLUMNS, 'locale'], rows });
  return {
    files: [xlsxFile(`${request.base} (dialogue).xlsx`, prepared.sheet)],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.containerCount,
    wordCount: table.words,
    skippedDocs: [],
    notes: [...table.notes, ...table.inkTargetNotes, ...prepared.notes],
  };
}
