/**
 * The Word reader (#279, epic #263): a `.docx` read into the import block list on the shared zip and XML layer.
 * An own reader by decision 1 — no mammoth, no second zip library, and a reject mode for tracked changes. Nothing
 * here runs, fetches or evaluates; pandoc and mammoth were behavioural references only and no code is copied.
 *
 * This module opens the archive and its parts, fills the walk state, hands the body to body.ts and the inline runs to
 * runs.ts, then gathers the pictures and metadata into the result. A batch zip of `.docx` files is read here too.
 */

import type { ImportDocument } from '@caotang/import-core';
import { readXml } from '@caotang/import-read/xml';
import { openZip, type ImportArchive } from '@caotang/import-read/zip';

import { applyRelativeSizes, readBody } from './body.js';
import { kid, parseCore, parseNotes, parseNumbering, parseRels, parseStyles } from './parts.js';
import { EMPTY_CHANGES, EMPTY_DROPPED, type WalkState } from './state.js';
import type { DocxChanges, DocxDropped, DocxError, DocxImport, DocxOptions, DocxResult } from './types.js';

export type { DocxChanges, DocxDropped, DocxError, DocxImport, DocxOptions, DocxResult, TrackedMode } from './types.js';

/** Read one opened `.docx` archive. */
export async function readDocxArchive(archive: ImportArchive, options: DocxOptions = {}): Promise<DocxResult> {
  const documentEntry = archive.entry('word/document.xml');
  if (documentEntry === undefined) return { ok: false, error: { kind: 'not-docx' } };
  const read = await archive.read('word/document.xml');
  if (!read.ok) return { ok: false, error: { kind: 'archive', message: read.error.message } };
  const parsed = readXml(read.value);
  if (!parsed.ok) return { ok: false, error: { kind: 'not-xml', message: parsed.error.message } };

  const textOfPart = async (path: string): Promise<string> => {
    const entry = archive.entry(path);
    if (entry === undefined) return '';
    const bytes = await archive.read(path);
    if (!bytes.ok) return '';
    return new TextDecoder().decode(bytes.value);
  };

  const state: WalkState = {
    options: {
      tracked: options.tracked ?? 'accept',
      underlineAs: options.underlineAs ?? 'italic',
      images: options.images ?? true,
      comments: options.comments ?? true,
      unit: options.unit,
      refPrefix: options.refPrefix ?? 'import:docx-image-',
    },
    styles: parseStyles(await textOfPart('word/styles.xml')),
    numbering: parseNumbering(await textOfPart('word/numbering.xml')),
    rels: parseRels(await textOfPart('word/_rels/document.xml.rels')),
    footnotes: parseNotes(await textOfPart('word/footnotes.xml'), 'footnote'),
    endnotes: parseNotes(await textOfPart('word/endnotes.xml'), 'endnote'),
    comments: parseNotes(await textOfPart('word/comments.xml'), 'comment'),
    blocks: [],
    losses: [],
    notes: [],
    commentList: [],
    assets: [],
    assetData: new Map(),
    imageTargets: new Map(),
    imagePlacements: [],
    remoteImages: [],
    changes: { ...EMPTY_CHANGES },
    dropped: { ...EMPTY_DROPPED },
    deletions: [],
    sizes: [],
    paragraphSizes: new Map(),
    pageBreakInRuns: false,
    noteIndex: 0,
    imageIndex: 0,
    openComments: new Map(),
    tocDepth: 0,
  };

  const body = kid(parsed.document.root, 'body');
  if (body === undefined) return { ok: false, error: { kind: 'not-docx' } };

  readBody(body, state);
  applyRelativeSizes(state);

  const assetData = new Map<string, Uint8Array>();
  for (const [ref, target] of state.imageTargets) {
    const path = target.startsWith('/') ? target.slice(1) : `word/${target.replace(/^\.\//, '')}`;
    const bytes = await archive.read(path);
    if (!bytes.ok) {
      state.losses.push({ code: 'image-unreadable', message: `The picture “${target}” is not in the file.` });
      continue;
    }
    assetData.set(ref, bytes.value);
    const asset = state.assets.find((entry) => entry.ref === ref);
    if (asset !== undefined) asset.bytes = bytes.value.length;
  }

  const core = parseCore(await textOfPart('docProps/core.xml'));
  const document: ImportDocument = {
    blocks: state.blocks,
    footnotes: state.notes,
    comments: state.commentList,
    assets: state.assets.filter((asset) => assetData.has(asset.ref)),
    losses: state.losses,
    metadata: {
      ...(core.title === '' ? {} : { title: core.title }),
      ...(core.author === '' ? {} : { author: core.author }),
      ...(core.language === '' ? {} : { language: core.language }),
    },
  };
  if (state.blocks.length === 0) return { ok: false, error: { kind: 'empty' } };

  return {
    ok: true,
    value: {
      document,
      title: core.title,
      author: core.author,
      language: core.language,
      assetData,
      changes: state.changes,
      dropped: state.dropped,
      deletions: state.deletions,
      remoteImages: state.remoteImages,
    },
  };
}

/** Read a `.docx`'s bytes: the zip is opened with the shared caps and zip-bomb guard. */
export async function readDocx(bytes: Uint8Array, options: DocxOptions = {}): Promise<DocxResult> {
  const archive = await openZip(bytes);
  if (!archive.ok) return { ok: false, error: { kind: 'archive', message: archive.error.message } };
  return readDocxArchive(archive.value, options);
}

/** Why a `.docx` inside a batch zip is skipped in the merged report, by the error kind its reader returned. */
const SKIP_REASON: Readonly<Record<DocxError['kind'], string>> = {
  'not-docx': 'is not a Word document',
  empty: 'has no importable text',
  archive: 'could not be read',
  'not-xml': 'could not be read',
};

/**
 * A zip **of** `.docx` files (a Sudowrite or NovelCrafter project export): one unit per file, so the splitter makes a
 * chapter per file, and each file's pictures keep their own refs.
 */
export async function readDocxZip(bytes: Uint8Array, options: DocxOptions = {}): Promise<DocxResult> {
  const outer = await openZip(bytes);
  if (!outer.ok) return { ok: false, error: { kind: 'archive', message: outer.error.message } };
  const files = outer.value.entries.filter((entry) => /\.docx$/i.test(entry.path)).map((entry) => entry.path);
  if (files.length === 0) return { ok: false, error: { kind: 'not-docx' } };

  const merged: DocxImport = {
    document: { blocks: [], footnotes: [], comments: [], assets: [], losses: [], metadata: {} },
    title: '',
    author: '',
    language: '',
    assetData: new Map(),
    changes: { ...EMPTY_CHANGES },
    dropped: { ...EMPTY_DROPPED },
    deletions: [],
    remoteImages: [],
  };
  for (const [index, path] of files.entries()) {
    const skip = (why: string): void => {
      merged.document.losses?.push({ code: 'unsupported', message: `The Word file “${path}” ${why}, so it is skipped.` });
    };
    const bytesIn = await outer.value.read(path);
    if (!bytesIn.ok) {
      skip('could not be read from the batch zip');
      continue;
    }
    const inner = await openZip(bytesIn.value);
    if (!inner.ok) {
      skip('is not a readable zip file');
      continue;
    }
    const read = await readDocxArchive(inner.value, { ...options, unit: path, refPrefix: `import:docx-image-${index + 1}-` });
    if (!read.ok) {
      skip(SKIP_REASON[read.error.kind]);
      continue;
    }
    const offset = merged.document.blocks.length;
    merged.document.blocks.push(...read.value.document.blocks);
    merged.document.footnotes?.push(...(read.value.document.footnotes ?? []).map((note) => ({ ...note, blockIndex: note.blockIndex + offset })));
    merged.document.comments?.push(...(read.value.document.comments ?? []).map((note) => ({ ...note, blockIndex: note.blockIndex + offset })));
    merged.document.assets?.push(...(read.value.document.assets ?? []));
    merged.document.losses?.push(...(read.value.document.losses ?? []).map((loss) => ({ ...loss, ...(loss.blockIndex === undefined ? {} : { blockIndex: loss.blockIndex + offset }) })));
    for (const [ref, data] of read.value.assetData) merged.assetData.set(ref, data);
    for (const key of Object.keys(merged.changes) as (keyof DocxChanges)[]) merged.changes[key] += read.value.changes[key];
    for (const key of Object.keys(merged.dropped) as (keyof DocxDropped)[]) merged.dropped[key] += read.value.dropped[key];
    merged.deletions.push(...read.value.deletions.map((deletion) => ({ ...deletion, blockIndex: deletion.blockIndex + offset })));
    for (const target of read.value.remoteImages) if (!merged.remoteImages.includes(target)) merged.remoteImages.push(target);
    if (merged.title === '') merged.title = read.value.title;
    if (merged.author === '') merged.author = read.value.author;
    if (merged.language === '') merged.language = read.value.language;
  }
  if (merged.document.blocks.length === 0) {
    const skipped = (merged.document.losses ?? []).map((loss) => loss.message ?? '').filter((message) => message !== '');
    return { ok: false, error: { kind: 'empty', ...(skipped.length === 0 ? {} : { message: `No Word file in the batch contained importable text. ${skipped.join(' ')}` }) } };
  }
  return { ok: true, value: merged };
}
