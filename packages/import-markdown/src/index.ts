/**
 * @caotang/import-markdown: the Markdown reader (#280, epic #263).
 *
 * Reads a single `.md` file, a folder of chapters and scenes, or a zip of
 * either, into the import block list (import-core.md §2) with its front matter
 * mapped and its losses. No DOM, no third-party dependencies: it runs on the
 * main thread, in a `'self'` Worker and in Node. Deciding where chapters and
 * scenes start is the shared splitter's job; this reader only emits blocks and
 * the per-file front-matter facts.
 */

import type { ImportAsset, ImportBlock, ImportDocument, LossWarning } from '@caotang/import-core';
import { decodePlainText } from '@caotang/import-read/text';
import type { DecodableEncoding } from '@caotang/store/encoding';
import { isArchiveResidue, type ImportArchive } from '@caotang/import-read/zip';
import { dropUnresolvedPictures, pictureRefusal, relativeCandidates, type PictureRefusal } from '@caotang/import-html';
import { parseMarkdownBody } from './markdown.js';
import { splitFrontMatter, mapFrontMatter, type MarkdownSceneFacts } from './frontmatter.js';

export { parseMarkdownBody } from './markdown.js';
export { dropUnresolvedPictures, pictureRefusal } from '@caotang/import-html';
export { splitFrontMatter, mapFrontMatter, mapScalarFields } from './frontmatter.js';
export type { MarkdownSceneFacts, MappedFrontMatter, FrontMatterFormat } from './frontmatter.js';

/** The front-matter facts for one source file, keyed by its `sourceUnit`. */
export interface MarkdownFileFacts {
  scene: MarkdownSceneFacts;
  notes: string;
}

export interface MarkdownImport {
  document: ImportDocument;
  /** Per-file front matter, keyed by the blocks' `sourceUnit`. */
  frontMatter: Record<string, MarkdownFileFacts>;
  /** The import's title: the first file's `title`, else the folder/file name. */
  title: string;
  /** Resolved picture bytes by asset ref, for the picture pipeline (empty for a lone file). */
  assetData: Map<string, Uint8Array>;
  /** Each picture token's original target in the source, so a container can resolve its bytes. */
  imageTargets: Map<string, string>;
  /** Every http(s) picture address the source named. They are listed and never downloaded in this import. */
  remoteImages: readonly string[];
  /** Archive members that are neither Markdown nor pictures, macOS/Finder residue apart. */
  leftOut: readonly string[];
}

export type MarkdownError =
  | { kind: 'ask-encoding'; suggested: DecodableEncoding | undefined }
  | { kind: 'too-large'; bytes: number; limit: number }
  | { kind: 'too-many-lines'; lines: number; limit: number }
  | { kind: 'no-markdown' }
  | { kind: 'archive'; message: string };

export type MarkdownResult = { ok: true; value: MarkdownImport } | { ok: false; error: MarkdownError };

const MD_EXT = /\.(md|markdown|mdown|mkd)$/i;
const PICTURE_EXT = /\.(png|jpe?g|webp|gif|bmp|tiff?|svg|avif)$/i;

/** Numeric-prefix natural sort: `2.md` before `10.md`, case-insensitive. */
export function naturalCompare(a: string, b: string): number {
  const ax = a.toLowerCase();
  const bx = b.toLowerCase();
  const re = /(\d+)|(\D+)/g;
  const ap = ax.match(re) ?? [];
  const bp = bx.match(re) ?? [];
  for (let i = 0; i < Math.max(ap.length, bp.length); i += 1) {
    const as = ap[i];
    const bs = bp[i];
    if (as === undefined) return -1;
    if (bs === undefined) return 1;
    const an = /^\d/.test(as) ? Number(as) : NaN;
    const bn = /^\d/.test(bs) ? Number(bs) : NaN;
    if (!Number.isNaN(an) && !Number.isNaN(bn)) {
      if (an !== bn) return an - bn;
    } else if (as !== bs) {
      return as < bs ? -1 : 1;
    }
  }
  return 0;
}

const titleFromName = (name: string): string => {
  const base = name.split('/').pop() ?? name;
  return base.replace(MD_EXT, '').replace(/^\d+[ \t._-]+/, '').trim() || base;
};

export interface MarkdownReadOptions {
  encoding?: DecodableEncoding;
  /** Keeps this file's picture tokens apart from another's when a caller merges several files into one document. */
  tokenNamespace?: string;
  /**
   * Turn a picture whose bytes this read cannot carry into its alt text and a named loss. Archives always do this; a lone file
   * does it only when asked, because a container reader (TextBundle) may resolve the token itself.
   */
  dropUnresolved?: boolean;
}

const isInternetImage = (target: string): boolean => /^https?:\/\//i.test(target) || target.startsWith('//');

function internetImages(imageTargets: ReadonlyMap<string, string>): readonly string[] {
  return [...new Set([...imageTargets.values()].filter(isInternetImage))];
}

function internetRefs(imageTargets: ReadonlyMap<string, string>): ReadonlySet<string> {
  return new Set([...imageTargets.entries()].filter(([, target]) => isInternetImage(target)).map(([ref]) => ref));
}

function dropUnresolved(
  blocks: readonly ImportBlock[],
  imageTargets: ReadonlyMap<string, string>,
  resolved: ReadonlySet<string>,
  refused: ReadonlyMap<string, PictureRefusal>,
): { readonly blocks: ImportBlock[]; readonly losses: readonly LossWarning[] } {
  return dropUnresolvedPictures(blocks, resolved, imageTargets, refused, internetRefs(imageTargets));
}

/** Read one Markdown file's bytes into blocks and front-matter facts. */
export function readMarkdownFile(bytes: Uint8Array, fileName: string, options: MarkdownReadOptions = {}): MarkdownResult {
  const decoded = decodePlainText(bytes, options.encoding ? { encoding: options.encoding } : {});
  if (decoded.status === 'ask') return { ok: false, error: { kind: 'ask-encoding', suggested: decoded.suggested } };
  if (decoded.status === 'too-large') return { ok: false, error: { kind: 'too-large', bytes: decoded.bytes, limit: decoded.limit } };
  if (decoded.status === 'too-many-lines') return { ok: false, error: { kind: 'too-many-lines', lines: decoded.lines, limit: decoded.limit } };

  const { front, format, body } = splitFrontMatter(decoded.text);
  const parsed = parseMarkdownBody(body, fileName, options.tokenNamespace);
  const mapped = front !== null && format !== null ? mapFrontMatter(front, format) : { metadata: {}, scene: {}, notes: '' };

  let blocks = parsed.blocks;
  const losses = [...parsed.losses];
  let assets = parsed.imageRefs.map((ref) => ({ ref }));
  const footnotes = parsed.footnotes.map((fn) => ({ ...fn }));
  if (options.dropUnresolved === true) {
    const blockCount = blocks.length;
    const footnoteBlocks = footnotes.map((fn) => ({ kind: 'para' as const, md: fn.md, text: fn.md }));
    const dropped = dropUnresolved([...blocks, ...footnoteBlocks], parsed.imageTargets, new Set(), new Map());
    blocks = dropped.blocks.slice(0, blockCount);
    for (const [index, fn] of footnotes.entries()) {
      const rewritten = dropped.blocks[blockCount + index];
      if (rewritten !== undefined && rewritten.kind === 'para') footnotes[index] = { ...fn, md: rewritten.md };
    }
    losses.push(...dropped.losses);
    assets = [];
  }

  const document: ImportDocument = {
    blocks,
    footnotes,
    losses,
    metadata: mapped.metadata,
    assets,
  };
  const title = mapped.metadata.title ?? titleFromName(fileName);
  return {
    ok: true,
    value: {
      document,
      frontMatter: Object.fromEntries([[fileName, { scene: mapped.scene, notes: mapped.notes }]]),
      title,
      assetData: new Map(),
      imageTargets: parsed.imageTargets,
      remoteImages: internetImages(parsed.imageTargets),
      leftOut: [],
    },
  };
}

/** The Markdown files of an archive, in natural order, residue and non-Markdown left out. */
function markdownPaths(archive: ImportArchive): string[] {
  return archive.entries
    .map((e) => e.path)
    .filter((p) => MD_EXT.test(p) && !isArchiveResidue(p))
    .sort(naturalCompare);
}

/** Archive members outside the import: neither a Markdown document nor a picture a relative reference may resolve to. */
function leftOutPaths(archive: ImportArchive): readonly string[] {
  return archive.entries
    .map((entry) => entry.path)
    .filter((path) => !isArchiveResidue(path) && !MD_EXT.test(path) && !PICTURE_EXT.test(path))
    .sort(naturalCompare);
}

/** Rewrite footnote references outside inline and fenced code; literal `[^n]` in code is not a reference. */
function rewriteFootnoteReferences(md: string, labelOf: ReadonlyMap<string, string>): string {
  const rewriteText = (text: string): string => {
    let out = '';
    let index = 0;
    while (index < text.length) {
      if (text[index] === '\\') {
        out += text.slice(index, Math.min(index + 2, text.length));
        index += 2;
        continue;
      }
      if (text[index] === '`') {
        let end = index;
        while (end < text.length && text[end] === '`') end += 1;
        const tickCount = end - index;
        let closeEnd = -1;
        let scan = end;
        while (scan < text.length) {
          if (text[scan] !== '`') {
            scan += 1;
            continue;
          }
          let runEnd = scan;
          while (runEnd < text.length && text[runEnd] === '`') runEnd += 1;
          if (runEnd - scan === tickCount) {
            closeEnd = runEnd;
            break;
          }
          scan = runEnd;
        }
        if (closeEnd === -1) {
          out += text.slice(index, end);
          index = end;
        } else {
          out += text.slice(index, closeEnd);
          index = closeEnd;
        }
        continue;
      }
      if (text.startsWith('[^', index)) {
        const close = text.indexOf(']', index + 2);
        if (close !== -1) {
          const label = text.slice(index + 2, close);
          const namespaced = labelOf.get(label);
          if (namespaced !== undefined) {
            out += `[^${namespaced}]`;
            index = close + 1;
            continue;
          }
        }
      }
      out += text[index] as string;
      index += 1;
    }
    return out;
  };

  const lines = md.split('\n');
  const rewritten: string[] = [];
  let fenceMarker = '';
  let fenceLength = 0;
  let indentedCode = false;
  let paragraph: string[] = [];
  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    rewritten.push(rewriteText(paragraph.join('\n')));
    paragraph = [];
  };
  for (const line of lines) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== null) {
      flushParagraph();
      const marker = ((fence[1] as string)[0] as string);
      const length = (fence[1] as string).length;
      if (fenceMarker === '') {
        fenceMarker = marker;
        fenceLength = length;
      } else if (marker === fenceMarker && length >= fenceLength && (fence[2] as string).trim() === '') {
        fenceMarker = '';
        fenceLength = 0;
      }
      rewritten.push(line);
      continue;
    }
    if (fenceMarker !== '') {
      rewritten.push(line);
      continue;
    }
    const indented = line.startsWith('    ') || line.startsWith('\t');
    if (indentedCode) {
      if (indented || line.trim() === '') {
        rewritten.push(line);
        continue;
      }
      indentedCode = false;
    }
    if (line.trim() === '') {
      flushParagraph();
      rewritten.push(line);
      continue;
    }
    if (indented && paragraph.length === 0) {
      indentedCode = true;
      rewritten.push(line);
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();
  return rewritten.join('\n');
}

/**
 * Read a folder or zip of Markdown files. Each file is a scene (`sourceUnit`);
 * the preview groups the files back under the directory chapters the archive declares.
 * Relative images are resolved against the archive, nearest the referencing
 * file's folder first. A picture with no usable bytes never reaches the commit
 * as an internal `import:` ref: its alt text stays and the target is a loss.
 */
export async function readMarkdownArchive(archive: ImportArchive, options: MarkdownReadOptions = {}): Promise<MarkdownResult> {
  const paths = markdownPaths(archive);
  if (paths.length === 0) return { ok: false, error: { kind: 'no-markdown' } };

  let blocks: ImportDocument['blocks'] = [];
  const footnotes: NonNullable<ImportDocument['footnotes']> = [];
  const losses: NonNullable<ImportDocument['losses']> = [];
  const frontMatter = Object.create(null) as Record<string, MarkdownFileFacts>;
  const assets = new Map<string, ImportAsset>();
  const imageTargets = new Map<string, string>();
  const imageUnits = new Map<string, string>();
  const metadata: Record<string, string> = {};
  let title: string | undefined;

  for (const [index, path] of paths.entries()) {
    const read = await archive.read(path);
    if (!read.ok) return { ok: false, error: { kind: 'archive', message: read.error.message } };
    const decoded = decodePlainText(read.value, options.encoding ? { encoding: options.encoding } : {});
    if (decoded.status === 'ask') return { ok: false, error: { kind: 'ask-encoding', suggested: decoded.suggested } };
    if (decoded.status === 'too-large') return { ok: false, error: { kind: 'too-large', bytes: decoded.bytes, limit: decoded.limit } };
    if (decoded.status === 'too-many-lines') return { ok: false, error: { kind: 'too-many-lines', lines: decoded.lines, limit: decoded.limit } };

    const { front, format, body } = splitFrontMatter(decoded.text);
    const parsed = parseMarkdownBody(body, path, String(index));
    const mapped = front !== null && format !== null ? mapFrontMatter(front, format) : { metadata: {}, scene: {}, notes: '' };
    if (title === undefined && mapped.metadata.title) title = mapped.metadata.title;
    for (const [key, value] of Object.entries(mapped.metadata)) {
      if (value !== undefined && metadata[key] === undefined) metadata[key] = value;
    }

    const labelOf = new Map<string, string>();
    for (const fn of parsed.footnotes) labelOf.set(fn.label, `${index + 1}-${fn.label}`);
    const unitBlocks = parsed.blocks.map((block) => {
      if (block.kind !== 'heading' && block.kind !== 'para' && block.kind !== 'other') return block;
      const md = rewriteFootnoteReferences(block.md, labelOf);
      if (block.kind === 'other') return { ...block, md };
      const text = rewriteFootnoteReferences(block.text, labelOf);
      return { ...block, md, text };
    });
    const offset = blocks.length;
    blocks.push(...unitBlocks);
    for (const fn of parsed.footnotes) footnotes.push({ ...fn, label: labelOf.get(fn.label) ?? fn.label, blockIndex: fn.blockIndex + offset });
    losses.push(...parsed.losses);
    frontMatter[path] = { scene: mapped.scene, notes: mapped.notes };
    for (const ref of parsed.imageRefs) if (!assets.has(ref)) assets.set(ref, { ref });
    for (const [token, target] of parsed.imageTargets) {
      if (!imageTargets.has(token)) imageTargets.set(token, target);
      if (!imageUnits.has(token)) imageUnits.set(token, path);
    }
  }

  const assetData = new Map<string, Uint8Array>();
  const refused = await resolveImages(archive, assets, imageTargets, imageUnits, assetData);
  const blockCount = blocks.length;
  const footnoteBlocks = footnotes.map((fn) => ({ kind: 'para' as const, md: fn.md, text: fn.md }));
  const dropped = dropUnresolved([...blocks, ...footnoteBlocks], imageTargets, new Set(assetData.keys()), refused);
  blocks = dropped.blocks.slice(0, blockCount);
  for (const [index, fn] of footnotes.entries()) {
    const rewritten = dropped.blocks[blockCount + index];
    if (rewritten !== undefined && rewritten.kind === 'para') footnotes[index] = { ...fn, md: rewritten.md };
  }
  losses.push(...dropped.losses);
  const resolvedAssets = [...assets.values()].filter((asset) => assetData.has(asset.ref));

  const document: ImportDocument = {
    blocks,
    footnotes,
    losses,
    ...(Object.keys(metadata).length > 0 ? { metadata: { ...metadata } } : {}),
    assets: resolvedAssets,
  };
  return {
    ok: true,
    value: {
      document,
      frontMatter,
      title: title ?? titleFromName(paths[0] as string),
      assetData,
      imageTargets,
      remoteImages: internetImages(imageTargets),
      leftOut: leftOutPaths(archive),
    },
  };
}

/**
 * Fill image assets with bytes from the archive where a matching file exists, and return the refs the picture pipeline would
 * refuse. The referencing file's own folder is tried first through the shared relative-path walk; `..` climbs one folder, and a
 * target that climbs above the archive reads nothing.
 */
async function resolveImages(
  archive: ImportArchive,
  assets: Map<string, ImportAsset>,
  imageTargets: Map<string, string>,
  imageUnits: ReadonlyMap<string, string>,
  assetData: Map<string, Uint8Array>,
): Promise<ReadonlyMap<string, PictureRefusal>> {
  const refused = new Map<string, PictureRefusal>();
  if (assets.size === 0) return refused;
  for (const [ref, asset] of assets) {
    const target = imageTargets.get(ref) ?? ref;
    if (isInternetImage(target) || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const unit = imageUnits.get(ref) ?? '';
    let decodedTarget = target;
    try {
      decodedTarget = decodeURIComponent(target);
    } catch {
      decodedTarget = target;
    }
    for (const candidate of relativeCandidates(unit, decodedTarget)) {
      const entry = archive.entry(candidate);
      if (!entry) continue;
      const read = await archive.read(candidate);
      if (!read.ok) break;
      const why = pictureRefusal(read.value);
      if (why !== undefined) {
        refused.set(ref, why);
        break;
      }
      assets.set(ref, { ...asset, name: candidate.split('/').pop(), bytes: read.value.length });
      assetData.set(ref, read.value);
      break;
    }
  }
  return refused;
}
