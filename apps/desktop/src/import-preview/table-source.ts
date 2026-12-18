/**
 * **Import spreadsheet…** through the shared preview (#288, #289): delimited rows or one Excel worksheet become codex entries or timeline scenes.
 * Decoding and RFC 4180 parsing run in the preview's `'self'` Worker; mapping and re-planning stay cheap on the main
 * thread. The first twenty rows are shown with a role dropdown per column, a writer's mapping is reapplied to the
 * same column layout, and Import commits one `binder.importTree`.
 */
/* lingui-set comment="The CSV/TSV table import. Interpolated values: file, column, value and row name text; count, rows, line and limit are counts; encoding is an encoding's name." */

import { plural, t } from '@lingui/core/macro';
import {
  buildTimelineRows,
  guessColumnRoles,
  mapCodexRows,
  tableCellText,
  tableColumns,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  typeWord,
  type ColumnRole,
  type MappedTimelineRow,
  type TableDelimiter,
  type TableParse,
  type TableCellRow,
} from '@caotang/import-table';
import { codexImportCommands, IMPORT_TREE_NODES_MAX } from '@caotang/bus';
import { MAX_TEXT_BYTES, MAX_TEXT_LINES } from '@caotang/import-read/text';
import { ARCHIVE_LIMITS } from '@caotang/import-read/zip';
import type { DecodableEncoding } from '@caotang/store/encoding';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewChip, PreviewCodexRow, PreviewLoss, PreviewNode, PreviewPlan, PreviewSettings } from './model.js';
import { flattenTree } from './shape.js';
import { ReaderHost } from './reader-host.js';
import { EMPTY_COUNTS, NO_SETTINGS, emptyPlan, wordsIn } from './source-factory.js';
import { encodingChip, encodingLabel, isEncoding } from './text-source.js';

export type TableImportOpening = { readonly ok: true; readonly source: ImportPreviewSource } | { readonly ok: false; readonly message: string };

const MODE = 'table-mode';
const HEADER = 'table-header';
const DELIMITER = 'table-delimiter';
const SHEET = 'table-sheet';
const ENCODING = 'table-encoding';
const DATE_FORMAT = 'table-date-format';
const DAY_ZERO = 'table-day-zero';
const TYPE_PREFIX = 'table-type-';
const ROLE_PREFIX = 'table-role-';
const STORAGE_PREFIX = 'caotang.import-table.v1:';

const CODEX_ROLES: readonly ColumnRole[] = ['name', 'aliases', 'type', 'description', 'long-text', 'tags', 'include-policy', 'image-file', 'relation', 'detail', 'scope', 'ignore'];
const TIMELINE_ROLES: readonly ColumnRole[] = ['title', 'start', 'end', 'duration', 'order', 'part', 'folder', 'pov', 'participants', 'location', 'arc', 'summary', 'body', 'ignore'];

interface CachedCsvTable {
  readonly kind: 'csv';
  readonly encoding: DecodableEncoding;
  readonly guessed: boolean;
  readonly candidates: readonly { readonly encoding: DecodableEncoding }[];
  readonly parse: TableParse;
}

interface CachedXlsxTable {
  readonly kind: 'xlsx';
  readonly sheets: string[];
  readonly sheet: string;
  readonly rows: TableCellRow[];
  readonly formulas: number;
  readonly times: number;
  readonly errors: number;
  readonly truncatedCells: number;
}

type CachedTable = CachedCsvTable | CachedXlsxTable;

interface FirstRead {
  readonly suggested: DecodableEncoding;
  readonly guessed: boolean;
  readonly choices: readonly DecodableEncoding[];
}

/** Each column role's name in the grid's dropdown, read in the interface's language when it is shown. */
const ROLE_WORDS: { readonly [R in ColumnRole]: () => string } = {
  name: () => t`Name`,
  aliases: () => t`Aliases`,
  type: () => t`Type`,
  description: () => t`Description`,
  'long-text': () => t`Long text`,
  tags: () => t`Tags`,
  'include-policy': () => t`Include policy`,
  'image-file': () => t`Image file`,
  relation: () => t`Relation to…`,
  detail: () => t`Detail field`,
  scope: () => t`Scope`,
  title: () => t`Title`,
  start: () => t`Start`,
  end: () => t`End`,
  duration: () => t`Duration`,
  order: () => t`Order`,
  part: () => t`Part`,
  folder: () => t`Part/Chapter/Scene marker`,
  pov: () => t`POV`,
  participants: () => t`Participants`,
  location: () => t`Location`,
  arc: () => t`Arc/plotline`,
  summary: () => t`Summary`,
  body: () => t`Body`,
  ignore: () => t`Ignore`,
};

const roleWord = (role: ColumnRole): string => ROLE_WORDS[role]();

const modeOf = (settings: PreviewSettings): 'codex' | 'timeline' => (settings.chips[MODE] === 'timeline' ? 'timeline' : 'codex');
const headerOf = (settings: PreviewSettings): boolean => settings.chips[HEADER] !== 'data';
const delimiterOf = (settings: PreviewSettings): TableDelimiter | undefined => {
  const value = settings.chips[DELIMITER];
  return value === ',' || value === ';' || value === '\t' || value === '|' ? value : undefined;
};
const encodingOf = (settings: PreviewSettings, first: FirstRead | null): DecodableEncoding | undefined => {
  const chosen = settings.chips[ENCODING];
  return isEncoding(chosen) ? chosen : first?.suggested;
};
const dateFormatOf = (settings: PreviewSettings): 'iso' | 'dmy' | 'mdy' => (settings.chips[DATE_FORMAT] as 'iso' | 'dmy' | 'mdy' | undefined) ?? 'iso';
const roleId = (mode: 'codex' | 'timeline', index: number): string => `${ROLE_PREFIX}${mode}-${index}`;
const roleOptions = (mode: 'codex' | 'timeline'): { value: string; label: string }[] => (mode === 'codex' ? CODEX_ROLES : TIMELINE_ROLES).map((role) => ({ value: role, label: roleWord(role) }));
const validRole = (mode: 'codex' | 'timeline', value: string | undefined): ColumnRole | undefined =>
  ((mode === 'codex' ? CODEX_ROLES : TIMELINE_ROLES) as readonly string[]).includes(value ?? '') ? (value as ColumnRole) : undefined;

/** The file is checked by size before its bytes are read. */
export function tableSizeRefusal(fileName: string, size: number, workbook = false): string | undefined {
  const limit = workbook ? ARCHIVE_LIMITS.maxArchiveBytes : MAX_TEXT_BYTES;
  if (size <= limit) return undefined;
  return t`${{ file: fileName }} is too large to import as a table: the import reads files up to ${{ limit: formatCount(limit / (1024 * 1024)) }} MB.`;
}

function storageKey(mode: 'codex' | 'timeline', columns: readonly string[]): string {
  return `${STORAGE_PREFIX}${mode}:${columns.map((column) => column.trim().toLowerCase()).join('\u001f')}`;
}

/** A remembered value, or undefined when there is none or the store cannot be read. */
function remembered(key: string): string | undefined {
  try {
    return globalThis.localStorage?.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function remember(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // A full or unavailable store must never block an import.
  }
}

function storedRoles(mode: 'codex' | 'timeline', columns: readonly string[]): ColumnRole[] {
  const raw = remembered(storageKey(mode, columns));
  if (raw === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((value) => validRole(mode, typeof value === 'string' ? value : undefined) ?? 'ignore') : [];
  } catch {
    return [];
  }
}

const saveRoles = (mode: 'codex' | 'timeline', columns: readonly string[], roles: readonly ColumnRole[]): void => remember(storageKey(mode, columns), JSON.stringify(roles));

const typeStorageKey = (value: string): string => `${STORAGE_PREFIX}type:${value.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')}`;
const storedType = (value: string): string | undefined => remembered(typeStorageKey(value));
const saveType = (value: string, mapped: string): void => remember(typeStorageKey(value), mapped);

/** The codex entities a timeline's rows name, each with its type: a POV or participant is a character, a location a location. */
function timelineEntities(rows: readonly MappedTimelineRow[]): Map<string, string> {
  const entities = new Map<string, string>();
  for (const row of rows) {
    if (row.pov !== undefined && row.pov !== '') entities.set(row.pov, 'character');
    for (const name of row.participants) entities.set(name, 'character');
    for (const name of row.locations) entities.set(name, 'location');
  }
  return entities;
}

/** An encoding and the other candidates the detection offered, each once. */
const encodingChoices = (encoding: DecodableEncoding, candidates: readonly { readonly encoding: DecodableEncoding }[]): DecodableEncoding[] => [...new Set([encoding, ...candidates.map((candidate) => candidate.encoding)])];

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

function mappingLossSentence(loss: { readonly code: string; readonly row?: number; readonly column?: string; readonly value?: string }): PreviewLoss {
  const line = loss.row ?? 0;
  const sentence = MAPPING_LOSSES[loss.code];
  return { message: sentence === undefined ? t`A required value is missing in row ${{ line }}.` : sentence(line, loss.value ?? '', loss.column) };
}

function parseLosses(parse: TableParse): PreviewLoss[] {
  return parse.losses.map((loss) => {
    if (loss.code === 'unterminated-quote') return { message: t`A quoted cell that starts on line ${{ line: loss.line ?? 0 }} never closes; the text read so far is kept.` };
    if (loss.code === 'inconsistent-row') return { message: t`${plural({ count: loss.count ?? 0 }, { one: '# row has', other: '# rows have' })} a different number of cells from the first row.`, count: loss.count };
    return { message: t`The table could not be read completely.` };
  });
}

function workbookLosses(cached: CachedXlsxTable): PreviewLoss[] {
  const losses: PreviewLoss[] = [];
  if (cached.times > 0) losses.push({ message: t`${plural({ count: cached.times }, { one: '# date cell carries', other: '# date cells carry' })} a time of day, which this import does not keep.`, count: cached.times });
  if (cached.truncatedCells > 0) losses.push({ message: t`${plural({ count: cached.truncatedCells }, { one: '# cell is', other: '# cells are' })} cut at Excel's own character limit.`, count: cached.truncatedCells });
  return losses;
}

/** Open a `.csv`, `.tsv` or `.txt` table, or an `.xlsx` workbook starting with the zip signature, for the shared preview. */
export function tablePreviewSource(fileName: string, bytes: Uint8Array): TableImportOpening {
  const workbook = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  const limit = workbook ? ARCHIVE_LIMITS.maxArchiveBytes : MAX_TEXT_BYTES;
  if (bytes.length > limit) return { ok: false, message: tableSizeRefusal(fileName, bytes.length, workbook) ?? '' };

  const host = new ReaderHost();
  const cache = new Map<string, CachedTable>();
  let first: FirstRead | null = null;
  let currentSettings: PreviewSettings = NO_SETTINGS;

  const keyOf = (settings: PreviewSettings): string => workbook ? `sheet|${settings.chips[SHEET] ?? 'first'}` : `${encodingOf(settings, first) ?? 'auto'}|${delimiterOf(settings) ?? 'auto'}`;
  const noRows = (): string => t`${{ file: fileName }} holds no readable table rows.`;
  /** A refusal for a table past a cap, by its kind, from the cap. */
  const TOO_MANY: Readonly<Record<string, (limit: number) => string>> = {
    'too-many-rows': (limit) => t`${{ file: fileName }} has more rows than one table import reads: at most ${{ limit: formatCount(limit) }}.`,
    'too-many-columns': (limit) => t`${{ file: fileName }} has more columns than one table import reads: at most ${{ limit: formatCount(limit) }}.`,
  };
  const parseFailure = (kind: string, limit?: number): Error => new Error(TOO_MANY[kind]?.(limit ?? 0) ?? noRows());
  const unreadableWorkbook = (): string => t`${{ file: fileName }} could not be read as an Excel workbook.`;
  /** A workbook refusal's sentence by its kind; any other kind holds no readable rows. */
  const WORKBOOK_FAILURES: Readonly<Record<string, (value: string) => string>> = {
    'too-many-rows': () => TOO_MANY['too-many-rows']?.(MAX_TABLE_ROWS) ?? '',
    'too-many-columns': () => TOO_MANY['too-many-columns']?.(MAX_TABLE_COLUMNS) ?? '',
    'too-many-cells': () => t`${{ file: fileName }} has more cells than one workbook import reads: at most ${{ limit: formatCount(2_000_000) }}.`,
    'unknown-sheet': (value) => t`${{ file: fileName }} has no worksheet named ${{ value }}.`,
    'no-sheets': () => t`${{ file: fileName }} holds no readable worksheets.`,
    'not-xlsx': unreadableWorkbook,
    archive: unreadableWorkbook,
    'not-xml': unreadableWorkbook,
  };
  const workbookFailure = (kind: string, value?: string): Error => new Error(WORKBOOK_FAILURES[kind]?.(value ?? '') ?? noRows());

  const cacheCsvReply = (reply: Awaited<ReturnType<ReaderHost['read']>>, settings: PreviewSettings): CachedCsvTable => {
    if (reply.kind !== 'table') throw new Error(t`The file could not be read as a table.`);
    if (reply.result.status !== 'read') throw new Error(t`The table text could not be decoded.`);
    if (!reply.result.parse.ok) throw parseFailure(reply.result.parse.error.kind, reply.result.parse.error.limit);
    const value: CachedCsvTable = { kind: 'csv', encoding: reply.result.encoding, guessed: reply.result.guessed, candidates: reply.result.candidates, parse: reply.result.parse.value };
    cache.clear();
    cache.set(keyOf(settings), value);
    return value;
  };

  const cacheXlsxReply = (reply: Awaited<ReturnType<ReaderHost['read']>>, settings: PreviewSettings): CachedXlsxTable => {
    if (reply.kind !== 'xlsx') throw new Error(t`The file could not be read as an Excel workbook.`);
    if (!reply.result.ok) throw workbookFailure(reply.result.error.kind, 'name' in reply.result.error ? reply.result.error.name : undefined);
    const value: CachedXlsxTable = { kind: 'xlsx', ...reply.result.value };
    cache.set(keyOf(settings), value);
    cache.set(`sheet|${value.sheet}`, value);
    return value;
  };

  const load = async (progress: (text: string) => void, signal: AbortSignal): Promise<void> => {
    progress(t`Reading ${{ file: fileName }}…`);
    const initial = NO_SETTINGS;
    if (workbook) {
      await host.open({ kind: 'open', reader: 'xlsx', bytes }, signal);
      cacheXlsxReply(await host.read({ kind: 'read', reader: 'xlsx' }, signal), initial);
      return;
    }
    await host.open({ kind: 'open', reader: 'table', bytes }, signal);
    const reply = await host.read({ kind: 'read', reader: 'table' }, signal);
    if (reply.kind !== 'table') throw new Error(t`The file could not be read as a table.`);
    if (reply.result.status === 'undecoded') {
      const decode = reply.result.decode;
      if (decode.status === 'too-large') throw new Error(tableSizeRefusal(fileName, decode.bytes) ?? '');
      if (decode.status === 'too-many-lines') throw new Error(t`${{ file: fileName }} has more lines than a table import reads: at most ${{ limit: formatCount(MAX_TEXT_LINES) }}.`);
      const suggested = decode.suggested;
      if (suggested === undefined) throw new Error(t`Caotang cannot tell which encoding ${{ file: fileName }} is in, so it cannot import it.`);
      const settings: PreviewSettings = { chips: { [ENCODING]: suggested }, options: {} };
      const second = await host.read({ kind: 'read', reader: 'table', encoding: suggested }, signal);
      const cached = cacheCsvReply(second, settings);
      first = { suggested, guessed: true, choices: encodingChoices(suggested, decode.detection.candidates) };
      cache.set(keyOf(initial), cached);
      return;
    }
    const cached = cacheCsvReply(reply, initial);
    first = { suggested: cached.encoding, guessed: cached.guessed, choices: cached.guessed ? encodingChoices(cached.encoding, cached.candidates) : [] };
    cache.set(keyOf(initial), cached);
  };

  const prepare = async (settings: PreviewSettings, signal: AbortSignal): Promise<void> => {
    if (cache.has(keyOf(settings))) return;
    if (workbook) {
      const sheet = settings.chips[SHEET];
      cacheXlsxReply(await host.read({ kind: 'read', reader: 'xlsx', ...(sheet === undefined ? {} : { sheet }) }, signal), settings);
      return;
    }
    const encoding = encodingOf(settings, first);
    const delimiter = delimiterOf(settings);
    const reply = await host.read({ kind: 'read', reader: 'table', ...(encoding === undefined ? {} : { encoding }), ...(delimiter === undefined ? {} : { delimiter }) }, signal);
    cacheCsvReply(reply, settings);
  };

  const cachedFor = (settings: PreviewSettings): CachedTable | undefined => cache.get(keyOf(settings)) ?? cache.values().next().value as CachedTable | undefined;

  const shapeFor = (settings: PreviewSettings) => {
    const cached = cachedFor(settings);
    if (cached === undefined) return undefined;
    const rows = cached.kind === 'csv' ? cached.parse.rows : cached.rows;
    const shape = tableColumns(rows, headerOf(settings));
    const mode = modeOf(settings);
    const guessed = guessColumnRoles(shape.columns, mode);
    const remembered = storedRoles(mode, shape.columns);
    const roles = shape.columns.map((_, index) => validRole(mode, settings.chips[roleId(mode, index)]) ?? remembered[index] ?? guessed[index] ?? 'ignore');
    return { cached, mode, ...shape, guessed, roles };
  };

  const timelineRowsFor = (settings: PreviewSettings) => {
    const shape = shapeFor(settings);
    if (shape === undefined || shape.mode !== 'timeline') return { shape, rows: [], losses: [] };
    return { shape, ...buildTimelineRows(shape.columns, shape.data, shape.roles, { dateFormat: dateFormatOf(settings) }) };
  };

  const typeValuesOf = (settings: PreviewSettings): string[] => {
    const shape = shapeFor(settings);
    if (shape === undefined || shape.mode !== 'codex') return [];
    const index = shape.roles.indexOf('type');
    if (index < 0) return [];
    return [...new Set(shape.data.map((row) => tableCellText(row.cells[index] ?? '')).filter((value) => value !== ''))];
  };
  const typeId = (index: number): string => `${TYPE_PREFIX}${index}`;
  /** The type the writer, the store or the value's own word gives a type value. */
  const typeChoice = (settings: PreviewSettings, value: string, index: number): string => settings.chips[typeId(index)] ?? storedType(value) ?? typeWord(value) ?? 'other';
  const typeOptions = (): { value: string; label: string }[] => [
    { value: 'character', label: t`Character` },
    { value: 'location', label: t`Location` },
    { value: 'object', label: t`Object` },
    { value: 'lore', label: t`Lore` },
    { value: 'subplot', label: t`Subplot` },
    { value: 'other', label: t`Other` },
  ];

  const chips = (): PreviewChip[] => {
    const settings = currentSettings;
    const shape = shapeFor(settings);
    const mode = shape?.mode ?? modeOf(settings);
    const rows = timelineRowsFor(settings).rows;
    const anchored = rows.filter((row) => row.startAbsolute === true);
    return [
      { id: MODE, label: t`Rows become`, value: mode, options: [{ value: 'codex', label: t`Codex entries` }, { value: 'timeline', label: t`Timeline scenes` }] },
      { id: HEADER, label: t`First row`, value: headerOf(settings) ? 'header' : 'data', options: [{ value: 'header', label: t`Column names` }, { value: 'data', label: t`Data` }] },
      ...(workbook && shape?.cached.kind === 'xlsx' && shape.cached.sheets.length > 1 ? [{ id: SHEET, label: t`Worksheet`, value: settings.chips[SHEET] ?? shape.cached.sheet, options: shape.cached.sheets.map((name) => ({ value: name, label: name })) }] : []),
      ...(workbook ? [] : [{ id: DELIMITER, label: t`Delimiter`, value: delimiterOf(settings) ?? 'auto', options: [{ value: 'auto', label: t`Automatic` }, { value: ',', label: t`Comma` }, { value: ';', label: t`Semicolon` }, { value: '\t', label: t`Tab` }, { value: '|', label: t`Pipe` }] }]),
      ...(workbook ? [] : encodingChip(ENCODING, first, settings.chips[ENCODING])),
      ...(mode === 'timeline' ? [
        { id: DATE_FORMAT, label: t`Date format`, value: settings.chips[DATE_FORMAT] ?? 'iso', options: [{ value: 'iso', label: t`ISO year-month-day` }, { value: 'dmy', label: t`Day/month/year` }, { value: 'mdy', label: t`Month/day/year` }] },
        { id: DAY_ZERO, label: t`Day zero`, value: settings.chips[DAY_ZERO] ?? 'earliest', options: [{ value: 'earliest', label: t`The earliest dated row` }, ...anchored.slice(0, 30).map((row) => ({ value: `row:${row.row}`, label: t`Row ${{ line: row.row }} — ${{ row: row.title }}` }))] },
      ] : []),
      ...(mode === 'codex' ? typeValuesOf(settings).map((value, index) => {
        return { id: typeId(index), label: t`Type “${{ value }}” becomes`, value: typeChoice(settings, value, index), options: typeOptions() };
      }) : []),
    ];
  };

  const codexRows = (settings: PreviewSettings): PreviewCodexRow[] => {
    const shape = shapeFor(settings);
    if (shape === undefined || commitRefusal(settings) !== undefined) return [];
    if (shape.mode === 'timeline') {
      return [...timelineEntities(timelineRowsFor(settings).rows).entries()].map(([name, type], index) => ({
        id: `timeline-codex-${index}`,
        name,
        type,
        cite: { quote: name },
        page: { title: name, body: `${name}\n\n${type === 'location' ? t`A timeline row names this location.` : t`A timeline row names this character.`}` },
        preferPage: true,
      }));
    }
    return mapCodexRows(shape.columns, shape.data, shape.roles).rows.map((row) => {
      const long = [...row.description].length > 2000;
      const description = long ? `${[...row.description].slice(0, 1997).join('')}…` : row.description;
      const sections = [
        row.name,
        row.description,
        row.longText,
        ...(row.imageFile === undefined ? [] : [`${roleWord('image-file')}: ${row.imageFile}`]),
        ...Object.entries(row.keptFields).map(([key, value]) => `${key}: ${value}`),
      ].filter((part) => part !== '');
      return {
        id: `row-${row.row}`,
        name: row.name,
        type: row.scope?.trim().toLowerCase() === 'world' ? 'lore' : (() => {
          const index = row.sourceType === undefined ? -1 : typeValuesOf(settings).indexOf(row.sourceType);
          return index >= 0 ? (settings.chips[typeId(index)] ?? storedType(row.sourceType ?? '') ?? row.type) : row.type;
        })(),
        description,
        keywords: [...row.keywords, ...(row.vendorType === undefined ? [] : [row.vendorType])],
        aliases: row.aliases,
        ...(row.includePolicy === undefined ? {} : { includePolicy: row.includePolicy }),
        cite: { quote: row.name },
        page: { title: row.name, body: sections.join('\n\n') },
        preferPage: true,
      };
    });
  };

  type MutablePreviewNode = {
    -readonly [K in keyof PreviewNode]: PreviewNode[K];
  } & { children?: MutablePreviewNode[] };

  const orderedTimelineRows = (rows: readonly MappedTimelineRow[]): MappedTimelineRow[] =>
    rows.length > 0 && rows.every((row) => row.order !== undefined) ? [...rows].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) : [...rows];

  const timelineTree = (rows: readonly MappedTimelineRow[], settings: PreviewSettings): { tree: PreviewNode[]; losses: PreviewLoss[]; scenes: number; words: number } => {
    const losses: PreviewLoss[] = [];
    const ordered = orderedTimelineRows(rows);
    const absolute = ordered.flatMap((row) => row.startAbsolute === true && row.start !== undefined ? [row.start] : []);
    const chosen = settings.chips[DAY_ZERO];
    const chosenRow = chosen?.startsWith('row:') === true ? ordered.find((row) => `row:${row.row}` === chosen) : undefined;
    const anchor = chosenRow?.start !== undefined ? chosenRow.start : absolute.length === 0 ? 0 : Math.min(...absolute);
    const roots: MutablePreviewNode[] = [];
    const scenes: MutablePreviewNode[] = [];
    let words = 0;

    const folderAt = (path: readonly string[], block: number): MutablePreviewNode => {
      let list = roots;
      let folder: MutablePreviewNode | undefined;
      for (const [depth, title] of path.entries()) {
        folder = list.find((node) => node.title === title && node.children !== undefined) as MutablePreviewNode | undefined;
        if (folder === undefined) {
          folder = { id: `folder-${path.slice(0, depth + 1).join('\u001f')}`, role: 'chapter', title, startBlock: block, endBlock: block, words: 0, children: [] };
          list.push(folder);
        }
        folder.endBlock = block;
        list = folder.children as MutablePreviewNode[];
      }
      return folder as MutablePreviewNode;
    };

    for (const [index, row] of ordered.entries()) {
      const body = row.body || row.summary;
      const bodyWords = wordsIn(body);
      const start = row.start === undefined ? undefined : row.start - (row.startAbsolute === true ? anchor : 0);
      words += bodyWords;
      const sceneMeta: NonNullable<PreviewNode['sceneMeta']> = {
        ...(row.pov === undefined ? {} : { pov: row.pov }),
        ...(start === undefined ? {} : { dayOffset: start }),
        ...(row.duration === undefined ? {} : { durationDays: row.duration }),
        ...(row.participants.length === 0 ? {} : { expectedPresent: row.participants }),
        ...(row.locations.length === 0 ? {} : { locations: row.locations }),
        ...(row.part?.trim().toLowerCase() === 'prologue' || row.part?.trim().toLowerCase() === 'epilogue' ? { storyPart: row.part.trim().toLowerCase() as 'prologue' | 'epilogue' } : row.part?.trim().toLowerCase() === 'main' ? { mainStory: true } : {}),
      };
      const scene: MutablePreviewNode = {
        id: `scene-${index}`,
        role: 'scene',
        title: row.title,
        startBlock: index,
        endBlock: index,
        words: bodyWords,
        body,
        synopsis: row.summary,
        ...(Object.keys(sceneMeta).length === 0 ? {} : { sceneMeta }),
      };
      scenes.push(scene);
      const marker = row.folder?.trim() ?? '';
      const path = marker === '' || marker.toLowerCase() === 'main' ? [t`Imported timeline`] : marker.split('/').map((part) => part.trim()).filter((part) => part !== '');
      const folder = folderAt(path.length === 0 ? [t`Imported timeline`] : path, index);
      folder.endBlock = index;
      (folder.children as MutablePreviewNode[]).push(scene);
    }

    // Import arcs as Caotang threads. The format carries no payoff scene, so the last scene in reading order is the fallback payoff;
    // a one-scene import cannot use itself as payoff and names the loss instead.
    const fallback = scenes[scenes.length - 1];
    const missingArcs = new Set<string>();
    for (const row of ordered) {
      if (row.arcs.length === 0) continue;
      const scene = scenes[ordered.indexOf(row)] as MutablePreviewNode;
      const payoff = fallback === scene && scenes.length > 1 ? scenes[0] : fallback;
      if (payoff === undefined || payoff === scene) {
        for (const arc of row.arcs) missingArcs.add(arc);
        continue;
      }
      scene.sceneMeta = { ...(scene.sceneMeta ?? {}), threads: row.arcs.map((arc) => ({ id: arc, payoff: `pending-node:${payoff.id}`, note: t`Imported plotline` })) };
    }
    if (missingArcs.size > 0) losses.push({ message: t`A plotline needs a different scene as its payoff, so a one-scene import cannot keep it: ${{ value: [...missingArcs].join(', ') }}` });
    return { tree: roots, losses, scenes: scenes.length, words };
  };

  const commitRefusal = (settings: PreviewSettings): string | undefined => {
    const shape = shapeFor(settings);
    if (shape === undefined || shape.mode === 'codex') return undefined;
    const mapped = timelineRowsFor(settings);
    const built = timelineTree(mapped.rows, settings);
    const nodes = flattenTree(built.tree).length;
    if (nodes > IMPORT_TREE_NODES_MAX) return t`This selection makes ${{ count: formatCount(nodes) }} binder nodes, over one import's limit of ${{ limit: formatCount(IMPORT_TREE_NODES_MAX) }}. Use a smaller file.`;
    const entities = timelineEntities(mapped.rows);
    if (entities.size > codexImportCommands.CODEX_IMPORT_BATCH_MAX) return t`This table makes ${{ count: formatCount(entities.size) }} codex entries, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_BATCH_MAX) }}. Split the table or import fewer rows at a time.`;
    return undefined;
  };

  const plan = (settings: PreviewSettings): PreviewPlan => {
    currentSettings = settings;
    const shape = shapeFor(settings);
    if (shape === undefined) return emptyPlan();
    saveRoles(shape.mode, shape.columns, shape.roles);
    if (shape.mode === 'codex') {
      for (const [index, value] of typeValuesOf(settings).entries()) saveType(value, typeChoice(settings, value, index));
    }
    const tableLosses = shape.cached.kind === 'csv' ? parseLosses(shape.cached.parse) : workbookLosses(shape.cached);
    const refusal = commitRefusal(settings);
    if (refusal !== undefined) return emptyPlan({ losses: [{ message: refusal }] });
    if (shape.mode === 'codex') {
      const mapped = mapCodexRows(shape.columns, shape.data, shape.roles);
      const rows = codexRows(settings);
      const body = rows.map((row) => `- ${row.name}`).join('\n');
      const worldRows = mapped.rows.filter((row) => row.scope?.trim().toLowerCase() === 'world').length;
      const tree: PreviewNode[] = [{ id: 'index', role: 'front', title: worldRows > 0 ? t`World history` : t`${{ file: fileName }} codex index`, startBlock: 0, endBlock: 0, words: rows.length, body, place: 'research' }];
      return {
        blocks: [{ kind: 'para', text: body }],
        markers: [],
        tree,
        counts: { ...EMPTY_COUNTS, words: rows.length },
        losses: [...tableLosses, ...mapped.losses.map(mappingLossSentence)],
        flags: [],
      };
    }
    const mapped = timelineRowsFor(settings);
    const built = timelineTree(mapped.rows, settings);
    const blocks = orderedTimelineRows(mapped.rows).map((row) => ({ kind: 'para' as const, text: row.body || row.summary }));
    return {
      blocks,
      markers: [],
      tree: built.tree,
      counts: { ...EMPTY_COUNTS, scenes: built.scenes, chapters: built.tree.length, words: built.words },
      losses: [...tableLosses, ...mapped.losses.map(mappingLossSentence), ...built.losses],
      flags: [],
    };
  };

  return {
    ok: true,
    source: {
      fileName,
      title: t`Import ${{ file: fileName }}`,
      intro: t`Choose what the rows become and what each column means. Nothing is written before Import.`,
      load,
      prepare,
      prepared: (settings) => cache.has(keyOf(settings)),
      dispose: () => host.dispose(),
      chips,
      options: () => [],
      plan,
      codexRows: () => codexRows(currentSettings),
      grid: (settings) => {
        const shape = shapeFor(settings);
        if (shape === undefined) return { columns: [], rows: [] };
        const options = roleOptions(shape.mode);
        return {
          columns: shape.columns.map((column, index) => ({ key: `${index}-${column}`, label: column, chipId: roleId(shape.mode, index), value: shape.roles[index] ?? 'ignore', options })),
          rows: shape.data.slice(0, 20).map((row) => row.cells),
        };
      },
      scanExtra: () => [],
      report: () => {
        const shape = shapeFor(currentSettings);
        const lines = [];
        if (shape !== undefined) lines.push(t`Rows are read as ${{ count: formatCount(shape.data.length) }} data rows. The column mapping is reapplied when this same column layout is imported again.`);
        if (shape?.cached.kind === 'xlsx') {
          lines.push(t`Rows come from the worksheet ${{ value: shape.cached.sheet }}.`);
          if (shape.cached.formulas > 0) lines.push(t`${plural({ count: shape.cached.formulas }, { one: '# formula is', other: '# formulas are' })} read as a cached value; formulas are never calculated.`);
          if (shape.cached.errors > 0) lines.push(t`${plural({ count: shape.cached.errors }, { one: '# cell holds', other: '# cells hold' })} a workbook error, kept as its text.`);
        }
        if (!workbook && first?.guessed === true) lines.push(t`The file is read as ${{ encoding: encodingLabel(encodingOf(currentSettings, first) ?? first.suggested) }}, a guess. If letters look wrong, choose another encoding.`);
        return [{ heading: t`Table`, label: t`Table`, lines }];
      },
      importLabel: (plan) => t`Import ${plural({ count: plan.counts.scenes > 0 ? plan.counts.scenes : plan.counts.words }, { one: '# row', other: '# rows' })}`,
    },
  };
}
