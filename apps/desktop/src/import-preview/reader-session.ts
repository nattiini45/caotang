/**
 * The reader dispatch the import preview's Worker runs (issues #283 / #274 / #390), as a DOM-free session factory. The Worker entry
 * (reader.worker.ts) creates one session and feeds it messages; the unit tests create one per fake Worker so the sources are exercised
 * on real reader output in Node, without a browser. Each session owns its cached input, so sessions never share state.
 *
 * The readers are imported on first use: the plain-text reader (`@caotang/import-read/text`), the captions reader
 * (`@caotang/import-captions`, which takes the text the plain-text reader decoded), the RTF and `.rtfd` readers
 * (`@caotang/import-rtf`), the archive reader (`@caotang/import-read/zip`) for every zip and picked folder, the Inklewriter reader
 * (`@caotang/import-inklewriter`, issue #286) and the Highland reader (`@caotang/import-highland`, issue #284). None needs a DOM.
 * fflate is reached only through the archive reader's `unzipSync`, never its async blob workers.
 */

import { t } from '@lingui/core/macro';

import type { ImportArchive } from '@caotang/import-read/zip';
import type { RtfReadResult, RtfdReadResult } from '@caotang/import-rtf';
import type { DecodableEncoding } from '@caotang/store/encoding';

import type { ReaderOpen, ReaderRead, ReaderResult, SerializableRtfResult } from './reader-protocol.js';
import { SCRIVENER_ZIP_LIMITS, scrivenerMemberNeeded } from './scrivener-members.js';
import { definedFields } from './shape.js';

type OpenReader = ReaderOpen['reader'];
type ReadReader = ReaderRead['reader'];
/** The read request a reader name stands for; `'rtf'` and `'rtfd'` share one. */
type ReadOf<R extends ReadReader, T = ReaderRead> = T extends { readonly reader: infer X } ? (R extends X ? T : never) : never;

/** What `open` caches: the request itself, and the archive it unpacked when its reader reads a zip or a folder. */
interface Opened {
  readonly open: ReaderOpen;
  readonly archive: ImportArchive | null;
}

/** The zips `open` unpacks before any read; every folder is unpacked too. */
const ZIPPED: ReadonlySet<OpenReader> = new Set<OpenReader>(['html-zip', 'epub', 'kanka', 'docx', 'novelwriter', 'novelcrafter-zip', 'markdown-zip', 'textbundle-zip', 'obsidian-zip', 'scrivener-zip']);

/** Flattens an RTF or archive refusal to a code and a message, so it survives the structured clone (an Error's own `code` does not). */
function serialiseRtf(result: RtfReadResult | RtfdReadResult): SerializableRtfResult {
  return result.ok ? { ok: true, value: result.value } : { ok: false, error: { code: result.error.code, message: result.error.message } };
}

const bytesOf = ({ open }: Opened): Uint8Array => ('bytes' in open ? open.bytes : new Uint8Array());
const fileNameOf = ({ open }: Opened): string | undefined => ('fileName' in open ? open.fileName : undefined);
function archiveOf({ archive }: Opened): ImportArchive {
  if (archive === null) throw new Error('The import reader was not opened.');
  return archive;
}

/** The decoded text of a plain-text input, or the decode's refusal. */
async function decoded(opened: Opened, encoding: DecodableEncoding | undefined) {
  const { decodePlainText } = await import('@caotang/import-read/text');
  return decodePlainText(bytesOf(opened), encoding === undefined ? {} : { encoding });
}

/** A screenplay's text, or why it is not read; the limits are the bus's own. */
async function screenplayText(bytes: Uint8Array, format: 'fountain' | 'fdx'): Promise<{ readonly text: string } | Extract<ReaderResult, { kind: 'screenplay' }>> {
  const { SCREENPLAY_IMPORT_TEXT_MAX } = await import('@caotang/bus');
  const maxBytes = SCREENPLAY_IMPORT_TEXT_MAX * 4;
  const refused = (code: 'too-large' | 'undecoded' | 'empty', message: string) => ({ kind: 'screenplay' as const, result: { ok: false as const, error: { code, message } } });
  if (bytes.byteLength > maxBytes) return refused('too-large', t`The file is ${{ count: bytes.byteLength }} bytes; the limit is ${{ limit: maxBytes }}.`);
  let text: string;
  if (format === 'fdx') {
    const { decodeXmlBytes } = await import('@caotang/import-read/xml');
    const xml = decodeXmlBytes(bytes, { maxInput: maxBytes });
    if (!xml.ok) return refused('undecoded', xml.error.message);
    text = xml.text;
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return refused('undecoded', t`The file is not valid UTF-8.`);
    }
  }
  if ([...text].length > SCREENPLAY_IMPORT_TEXT_MAX) {
    return refused('too-large', t({ message: `The script is longer than ${{ limit: SCREENPLAY_IMPORT_TEXT_MAX }} characters.`, comment: 'Shown when a Fountain or Final Draft import is too long; the value is the character limit.' }));
  }
  return text.trim() === '' ? refused('empty', t`The file is empty.`) : { text };
}

async function readRtfOrRtfd(opened: Opened, req: ReadOf<'rtf' | 'rtfd'>): Promise<ReaderResult> {
  const { readRtf, readRtfd } = await import('@caotang/import-rtf');
  const options = definedFields(req, ['underlineAs', 'assetPrefix']);
  return { kind: 'rtf', result: serialiseRtf(opened.archive === null ? readRtf(bytesOf(opened), options) : await readRtfd(opened.archive, options)) };
}

/** One read: the opens it may follow, the error when the open was another reader's, and the read itself. */
interface ReadEntry<R extends ReadReader> {
  readonly from: readonly OpenReader[];
  readonly wrong: () => Error;
  readonly read: (opened: Opened, req: ReadOf<R>) => Promise<ReaderResult>;
}

const READERS: { readonly [R in ReadReader]: ReadEntry<R> } = {
  text: {
    from: ['text'],
    wrong: () => new Error('The import reader is not a text reader.'),
    read: async (opened, req) => {
      const { plainTextBlocks } = await import('@caotang/import-read/text');
      const text = await decoded(opened, req.encoding);
      if (text.status !== 'decoded') return { kind: 'text', result: text };
      const blocks = plainTextBlocks(text.text, definedFields(req, ['paragraphs', 'fileName']));
      return { kind: 'text', result: { status: 'read', ...blocks, encoding: text.encoding, guessed: text.guessed, candidates: text.candidates } };
    },
  },
  captions: {
    from: ['captions'],
    wrong: () => new Error('The import reader is not a captions reader.'),
    read: async (opened, req) => {
      const { parseCaptions } = await import('@caotang/import-captions');
      const text = await decoded(opened, req.encoding);
      if (text.status !== 'decoded') return { kind: 'captions', result: { status: 'undecoded', decode: text } };
      return { kind: 'captions', result: { status: 'read', encoding: text.encoding, guessed: text.guessed, candidates: text.candidates, parse: parseCaptions(text.text) } };
    },
  },
  table: {
    from: ['table'],
    wrong: () => new Error('The import reader is not a table reader.'),
    read: async (opened, req) => {
      const { normalisePlainText } = await import('@caotang/import-read/text');
      const { parseTableText } = await import('@caotang/import-table');
      const text = await decoded(opened, req.encoding);
      if (text.status !== 'decoded') return { kind: 'table', result: { status: 'undecoded', decode: text } };
      const parse = parseTableText(normalisePlainText(text.text).text, definedFields(req, ['delimiter']));
      return { kind: 'table', result: { status: 'read', encoding: text.encoding, guessed: text.guessed, candidates: text.candidates, parse } };
    },
  },
  xlsx: {
    from: ['xlsx'],
    wrong: () => new Error('The import reader is not an Excel workbook reader.'),
    read: async (opened, req) => {
      const { readXlsx } = await import('@caotang/import-xlsx');
      return { kind: 'xlsx', result: await readXlsx(bytesOf(opened), definedFields(req, ['sheet'])) };
    },
  },
  yw7: { from: ['yw7'], wrong: () => new Error('The import reader is not a yWriter reader.'), read: async (opened) => ({ kind: 'yw7', result: (await import('@caotang/import-yw7')).readYw7(bytesOf(opened)) }) },
  scapple: { from: ['scapple'], wrong: () => new Error('The import reader is not a Scapple reader.'), read: async (opened) => ({ kind: 'scapple', result: (await import('@caotang/import-scapple')).readScapple(bytesOf(opened)) }) },
  plottr: { from: ['plottr'], wrong: () => new Error('The import reader is not a Plottr reader.'), read: async (opened) => ({ kind: 'plottr', result: (await import('@caotang/import-plottr')).readPlottr(bytesOf(opened)) }) },
  markdown: {
    from: ['markdown', 'markdown-zip', 'markdown-folder'],
    wrong: () => new Error('The import reader is not a Markdown reader.'),
    read: async (opened) => {
      const { readMarkdownFile, readMarkdownArchive } = await import('@caotang/import-markdown');
      const result = opened.archive === null
        ? readMarkdownFile(bytesOf(opened), fileNameOf(opened) ?? 'Markdown.md', { dropUnresolved: true })
        : await readMarkdownArchive(opened.archive);
      return { kind: 'markdown', result };
    },
  },
  scrivener: {
    from: ['scrivener-zip', 'scrivener-folder'],
    wrong: () => new Error('The import reader is not a Scrivener reader.'),
    read: async (opened, req) => ({ kind: 'scrivener', result: await (await import('@caotang/import-scrivener')).readScrivener(archiveOf(opened), req.projectPath) }),
  },
  obsidian: {
    from: ['obsidian-zip', 'obsidian-folder'],
    wrong: () => new Error('The import reader is not an Obsidian reader.'),
    read: async (opened, req) => ({ kind: 'obsidian', result: await (await import('@caotang/import-obsidian')).readObsidianVault(archiveOf(opened), req.options ?? {}) }),
  },
  novelwriter: {
    from: ['novelwriter', 'novelwriter-folder'],
    wrong: () => new Error('The import reader is not a novelWriter reader.'),
    read: async (opened) => ({ kind: 'novelwriter', result: await (await import('@caotang/import-novelwriter')).readNovelWriter(archiveOf(opened)) }),
  },
  novelcrafter: {
    from: ['novelcrafter-zip', 'novelcrafter-folder'],
    wrong: () => new Error('The import reader is not a NovelCrafter reader.'),
    read: async (opened) => {
      const { readNovelCrafterExport } = await import('@caotang/import-novelcrafter');
      const manuscript = opened.open.reader === 'novelcrafter-zip' ? opened.open.manuscript : undefined;
      return { kind: 'novelcrafter', result: await readNovelCrafterExport(archiveOf(opened), manuscript) };
    },
  },
  twine: {
    from: ['twine'],
    wrong: () => new Error('The import reader is not a Twine reader.'),
    read: async (opened) => {
      const { readTwineImport, TWINE_LIMITS } = await import('@caotang/dialogue');
      const bytes = bytesOf(opened);
      if (bytes.byteLength > TWINE_LIMITS.inputChars) {
        return { kind: 'twine', result: { ok: false, error: { code: 'too-large', message: t`The file is ${{ count: bytes.byteLength }} bytes; the limit is ${{ limit: TWINE_LIMITS.inputChars }}.` } } };
      }
      return { kind: 'twine', result: readTwineImport(new TextDecoder('utf-8').decode(bytes), fileNameOf(opened) ?? '') };
    },
  },
  screenplay: {
    from: ['screenplay'],
    wrong: () => new Error('The import reader is not a screenplay reader.'),
    read: async (opened) => {
      const format = opened.open.reader === 'screenplay' ? opened.open.format : 'fountain';
      const text = await screenplayText(bytesOf(opened), format);
      if (!('text' in text)) return text;
      const { importFdx, importFountainScript } = await import('./screenplay-parser.js');
      return format === 'fdx'
        ? { kind: 'screenplay', result: { ok: true, format: 'fdx', script: importFdx(text.text) } }
        : { kind: 'screenplay', result: { ok: true, format: 'fountain', script: importFountainScript(text.text) } };
    },
  },
  inklewriter: {
    from: ['inklewriter'],
    wrong: () => new Error('The import reader is not an Inklewriter reader.'),
    read: async (opened, req) => ({ kind: 'inklewriter', result: (await import('@caotang/import-inklewriter')).readInklewriter(bytesOf(opened), req.fileName ?? '') }),
  },
  html: {
    from: ['html', 'html-zip'],
    wrong: () => new Error('The import reader is not an HTML reader.'),
    read: async (opened) => {
      const { readHtmlFile, readHtmlArchive } = await import('@caotang/import-html');
      return { kind: 'html', result: opened.archive === null ? readHtmlFile(bytesOf(opened), fileNameOf(opened) ?? '') : await readHtmlArchive(opened.archive) };
    },
  },
  highland: {
    from: ['highland'],
    wrong: () => new Error('The import reader is not a Highland reader.'),
    read: async (opened, req) => ({ kind: 'highland', result: await (await import('@caotang/import-highland')).readHighland(bytesOf(opened), req.fileName ?? '') }),
  },
  epub: { from: ['epub'], wrong: () => new Error('The import reader is not an EPUB reader.'), read: async (opened) => ({ kind: 'epub', result: await (await import('@caotang/import-epub')).readEpubArchive(archiveOf(opened)) }) },
  ao3: {
    from: ['ao3'],
    wrong: () => new Error('The import reader is not an AO3 reader.'),
    read: async (opened) => {
      const { readAo3Html, readAo3Epub } = await import('@caotang/import-ao3');
      const bytes = bytesOf(opened);
      // An AO3 download is a page or a zip; the bytes say which, whatever the file was named.
      const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
      return { kind: 'ao3', result: zipped ? await readAo3Epub(bytes) : readAo3Html(bytes, fileNameOf(opened) ?? '') };
    },
  },
  kanka: {
    from: ['kanka'],
    wrong: () => new Error('The import reader is not a Kanka reader.'),
    read: async (opened, req) => ({ kind: 'kanka', result: await (await import('@caotang/import-kanka')).readKankaArchive(archiveOf(opened), definedFields(req, ['labels'])) }),
  },
  odt: { from: ['odt'], wrong: () => new Error('The import reader is not an OpenDocument reader.'), read: async (opened, req) => ({ kind: 'odt', result: await (await import('@caotang/import-odt')).readOdt(bytesOf(opened), req.options ?? {}) }) },
  docx: {
    from: ['docx'],
    wrong: () => new Error('The import reader is not a Word reader.'),
    read: async (opened, req) => {
      const { readDocxArchive, readDocxZip } = await import('@caotang/import-docx');
      const archive = archiveOf(opened);
      // One Word file, or a zip of them: the archive's own entries say which.
      const single = archive.entry('word/document.xml') !== undefined;
      return { kind: 'docx', result: single ? await readDocxArchive(archive, req.options ?? {}) : await readDocxZip(bytesOf(opened), req.options ?? {}) };
    },
  },
  textbundle: {
    from: ['textbundle-zip', 'textbundle-folder'],
    wrong: () => new Error('The import reader is not a TextBundle reader.'),
    read: async (opened) => {
      const bearBackup = opened.open.reader === 'textbundle-zip' && /\.bear2bk$/i.test(opened.open.fileName ?? '');
      return { kind: 'textbundle', result: await (await import('@caotang/import-textbundle')).readTextBundle(archiveOf(opened), { bearBackup }) };
    },
  },
  'textbundle-inspect': {
    from: ['textbundle-zip', 'textbundle-folder'],
    wrong: () => new Error('The import reader is not a TextBundle reader.'),
    read: async (opened) => ({ kind: 'textbundle-inspect', result: await (await import('@caotang/import-textbundle')).inspectTextBundle(archiveOf(opened)) }),
  },
  rtf: { from: ['rtf'], wrong: () => new Error('The import reader is not an RTF reader.'), read: readRtfOrRtfd },
  rtfd: { from: ['rtfd'], wrong: () => new Error('The import reader is not an RTFD reader.'), read: readRtfOrRtfd },
};

/** The opened input: a plain file at once, so a read posted right behind its open finds it; an archive once it is listed. */
function opening(open: ReaderOpen): Opened | Promise<Opened> {
  return !('files' in open) && !ZIPPED.has(open.reader) ? { open, archive: null } : openingArchive(open);
}

async function openingArchive(open: ReaderOpen): Promise<Opened> {
  const { openFolder, openZip } = await import('@caotang/import-read/zip');
  const scrivener = open.reader === 'scrivener-zip' || open.reader === 'scrivener-folder';
  const limits = scrivener ? SCRIVENER_ZIP_LIMITS : undefined;
  const archive = 'files' in open
    ? openFolder(open.files.map((file) => ({ path: file.path, size: file.size, read: async () => file.bytes })), limits)
    : await openZip(open.bytes, limits, scrivener ? scrivenerMemberNeeded : undefined);
  if (!archive.ok) throw new Error(archive.error.message);
  return { open, archive: archive.value };
}

/** One reader session: `open` caches the input, `read` re-reads it with the given options. */
export function createReaderSession(): (req: ReaderOpen | ReaderRead) => Promise<ReaderResult> {
  let opened: Opened | null = null;
  return async (req) => {
    if (req.kind === 'open') {
      const next = opening(req);
      opened = next instanceof Promise ? await next : next;
      return { kind: 'opened' };
    }
    if (opened === null) throw new Error('The import reader was not opened.');
    const entry = READERS[req.reader] as ReadEntry<ReadReader>;
    if (!entry.from.includes(opened.open.reader)) throw entry.wrong();
    return entry.read(opened, req);
  };
}
