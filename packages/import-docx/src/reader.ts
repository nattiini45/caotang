/**
 * The Word reader (#279, epic #263): a `.docx` read into the import block list on the shared zip and XML layer.
 * An own reader by decision 1 — no mammoth, no second zip library, and a reject mode for tracked changes. Nothing
 * here runs, fetches or evaluates; pandoc and mammoth were behavioural references only and no code is copied.
 *
 * This module opens the archive and its parts, fills the walk state, hands the body to body.ts and the inline runs to
 * runs.ts, then gathers the pictures and metadata into the result. A batch zip of `.docx` files is read here too.
 *
 * **Review mode (#439).** `tracked: 'review'` reads the file twice: once as a reader who accepted every change (the
 * document the import stores) and once as one who rejected every change. The pair, with the changes and comments the
 * first walk recorded, is what a pending review is derived from — so the two texts can never disagree about anything
 * but the tracked changes themselves. Each block is returned with the block of the other walk that came from the same
 * paragraph, so a whole paragraph a change deleted or inserted is known, never inferred.
 */

import type { ImportDocument } from '@caotang/import-core';
import { readXml } from '@caotang/import-read/xml';
import { openZip, type ImportArchive } from '@caotang/import-read/zip';

import { applyRelativeSizes, readBody } from './body.js';
import { kid, parseCore, parseNotes, parseNumbering, parseRels, parseStyles } from './parts.js';
import { EMPTY_CHANGES, EMPTY_DROPPED, type WalkState } from './state.js';
import type { DocxChanges, DocxDropped, DocxError, DocxImport, DocxOptions, DocxResult, DocxReview, DocxReviewAlignment, DocxReviewPlace, TrackedMode } from './types.js';

export type { DocxChanges, DocxDropped, DocxError, DocxImport, DocxOptions, DocxResult, DocxReview, DocxReviewAlignment, DocxReviewChange, DocxReviewComment, DocxReviewPlace, TrackedMode } from './types.js';

/** The parts of the archive every walk of one file shares. */
interface Parts {
  readonly styles: WalkState['styles'];
  readonly numbering: WalkState['numbering'];
  readonly rels: WalkState['rels'];
  readonly footnotes: WalkState['footnotes'];
  readonly endnotes: WalkState['endnotes'];
  readonly comments: WalkState['comments'];
}

/** A blank walk over the same parts, reading the tracked changes one way. */
function newWalk(options: DocxOptions, parts: Parts, tracked: TrackedMode, reviewWalk: boolean): WalkState {
  return {
    options: {
      tracked,
      underlineAs: options.underlineAs ?? 'italic',
      images: options.images ?? true,
      comments: options.comments ?? true,
      unit: options.unit,
      refPrefix: options.refPrefix ?? 'import:docx-image-',
    },
    styles: parts.styles,
    numbering: parts.numbering,
    rels: parts.rels,
    footnotes: parts.footnotes,
    endnotes: parts.endnotes,
    comments: parts.comments,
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
    reviewChanges: [],
    reviewComments: [],
    sourceBlocks: [],
    tocDepth: 0,
    reviewWalk,
    inChange: false,
  };
}

/**
 * How the two walks of a review read line up: the blocks each source element of the body pushed in each walk, paired by
 * position. Both walks read the same elements in the same order, so a block only one of them holds is a whole paragraph
 * a tracked change deleted or inserted.
 */
function alignmentOf(accepted: WalkState, rejected: WalkState): DocxReviewAlignment {
  const acceptedOfRejected = new Array<number>(rejected.blocks.length).fill(-1);
  const rejectedOfAccepted = new Array<number>(accepted.blocks.length).fill(-1);
  for (const [source, own] of accepted.sourceBlocks.entries()) {
    const other = rejected.sourceBlocks[source];
    if (other === undefined) break;
    for (let at = 0; at < Math.min(own.to - own.from, other.to - other.from); at += 1) {
      acceptedOfRejected[other.from + at] = own.from + at;
      rejectedOfAccepted[own.from + at] = other.from + at;
    }
  }
  return { acceptedOfRejected, rejectedOfAccepted };
}

/**
 * The block a change or a comment sits in: its paragraph's block in the accepted document, or, when a tracked change
 * deleted the whole paragraph so the accepted document holds none, the block the rejected document holds.
 */
function placeOf(accepted: WalkState, rejected: WalkState, source: number): DocxReviewPlace {
  const own = accepted.sourceBlocks[source];
  if (own !== undefined && own.to > own.from) return { blockIndex: own.from };
  const other = rejected.sourceBlocks[source];
  return other !== undefined && other.to > other.from ? { rejectedBlockIndex: other.from } : {};
}

/** The walk's blocks and side tables as an import document. */
function documentOf(state: WalkState, core: { title: string; author: string; language: string }, assets: WalkState['assets']): ImportDocument {
  return {
    blocks: state.blocks,
    footnotes: state.notes,
    comments: state.commentList,
    assets,
    losses: state.losses,
    metadata: {
      ...(core.title === '' ? {} : { title: core.title }),
      ...(core.author === '' ? {} : { author: core.author }),
      ...(core.language === '' ? {} : { language: core.language }),
    },
  };
}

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

  const parts: Parts = {
    styles: parseStyles(await textOfPart('word/styles.xml')),
    numbering: parseNumbering(await textOfPart('word/numbering.xml')),
    rels: parseRels(await textOfPart('word/_rels/document.xml.rels')),
    footnotes: parseNotes(await textOfPart('word/footnotes.xml'), 'footnote'),
    endnotes: parseNotes(await textOfPart('word/endnotes.xml'), 'endnote'),
    comments: parseNotes(await textOfPart('word/comments.xml'), 'comment'),
  };

  const tracked = options.tracked ?? 'accept';
  const state = newWalk(options, parts, tracked, false);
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
  const document = documentOf(state, core, state.assets.filter((asset) => assetData.has(asset.ref)));
  if (state.blocks.length === 0) return { ok: false, error: { kind: 'empty' } };

  let review: DocxReview | undefined;
  if (tracked === 'review') {
    // The same file as a reader who rejected every change sees it. `reviewWalk` keeps its note numbering in step with
    // the accepted walk and refuses the pictures inside tracked changes as the accepted walk does, so the two texts
    // differ only where a tracked change says they do.
    const rejected = newWalk(options, parts, 'reject', true);
    readBody(body, rejected);
    applyRelativeSizes(rejected);
    review = {
      rejected: documentOf(rejected, core, rejected.assets.filter((asset) => assetData.has(asset.ref))),
      changes: state.reviewChanges.map(({ source, change }) => ({ ...placeOf(state, rejected, source), change })),
      comments: state.reviewComments.map(({ source, comment }) => ({ ...placeOf(state, rejected, source), comment })),
      alignment: alignmentOf(state, rejected),
    };
  }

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
      ...(review === undefined ? {} : { review }),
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
  const review: DocxReview = { rejected: { blocks: [], footnotes: [], comments: [], assets: [], losses: [], metadata: {} }, changes: [], comments: [], alignment: { acceptedOfRejected: [], rejectedOfAccepted: [] } };
  let reviewed = false;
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
    if (read.value.review !== undefined) {
      reviewed = true;
      // The rejected document is split on its own, so its own side tables are keyed to its own blocks, which the next
      // file's blocks carry on from; the changes and comments are keyed to the walk each block index belongs to.
      const rejectedOffset = review.rejected.blocks.length;
      review.rejected.blocks.push(...read.value.review.rejected.blocks);
      review.rejected.footnotes?.push(...(read.value.review.rejected.footnotes ?? []).map((note) => ({ ...note, blockIndex: note.blockIndex + rejectedOffset })));
      review.rejected.comments?.push(...(read.value.review.rejected.comments ?? []).map((note) => ({ ...note, blockIndex: note.blockIndex + rejectedOffset })));
      review.rejected.assets?.push(...(read.value.review.rejected.assets ?? []));
      review.rejected.losses?.push(...(read.value.review.rejected.losses ?? []).map((loss) => ({ ...loss, ...(loss.blockIndex === undefined ? {} : { blockIndex: loss.blockIndex + rejectedOffset }) })));
      review.alignment.acceptedOfRejected.push(...read.value.review.alignment.acceptedOfRejected.map((block) => (block < 0 ? -1 : block + offset)));
      review.alignment.rejectedOfAccepted.push(...read.value.review.alignment.rejectedOfAccepted.map((block) => (block < 0 ? -1 : block + rejectedOffset)));
      const carried = <T extends { blockIndex?: number; rejectedBlockIndex?: number }>(entry: T): T => ({
        ...entry,
        ...(entry.blockIndex === undefined ? {} : { blockIndex: entry.blockIndex + offset }),
        ...(entry.rejectedBlockIndex === undefined ? {} : { rejectedBlockIndex: entry.rejectedBlockIndex + rejectedOffset }),
      });
      review.changes.push(...read.value.review.changes.map(carried));
      review.comments.push(...read.value.review.comments.map(carried));
    }
    if (merged.title === '') merged.title = read.value.title;
    if (merged.author === '') merged.author = read.value.author;
    if (merged.language === '') merged.language = read.value.language;
  }
  if (merged.document.blocks.length === 0) {
    const skipped = (merged.document.losses ?? []).map((loss) => loss.message ?? '').filter((message) => message !== '');
    return { ok: false, error: { kind: 'empty', ...(skipped.length === 0 ? {} : { message: `No Word file in the batch contained importable text. ${skipped.join(' ')}` }) } };
  }
  return { ok: true, value: { ...merged, ...(reviewed ? { review } : {}) } };
}
