/**
 * @caotang/import-markdown: the Markdown reader (#280, epic #263).
 *
 * Reads a single `.md` file, a folder of chapters and scenes, or a zip of
 * either, into the import block list (import-core.md §2) with its front matter
 * mapped and its losses. No DOM, no third-party dependencies: it runs on the
 * main thread, in a `'self'` Worker and in Node. Deciding where chapters and
 * scenes start is the shared splitter's job; this reader only emits blocks and
 * the per-file front-matter facts.
 *
 * Its pieces live beside it: order.ts (file order, titles, internet targets), footnotes.ts (archive footnote
 * renumbering), images.ts (picture bytes and drops), frontmatter.ts (fence split and mapping), markdown.ts (body
 * parser) and types.ts (the public shapes). This module orchestrates the single-file and archive reads.
 */

import type { ImportAsset, ImportDocument } from '@caotang/import-core';
import { decodePlainText } from '@caotang/import-read/text';
import type { ImportArchive } from '@caotang/import-read/zip';

import { rewriteFootnoteReferences } from './footnotes.js';
import { splitFrontMatter, mapFrontMatter } from './frontmatter.js';
import { dropUnresolved, resolveImages } from './images.js';
import { parseMarkdownBody } from './markdown.js';
import { internetImages, leftOutPaths, markdownPaths, titleFromName } from './order.js';
import type { MarkdownError, MarkdownFileFacts, MarkdownReadOptions, MarkdownResult } from './types.js';

export { parseMarkdownBody } from './markdown.js';
export { dropUnresolvedPictures, pictureRefusal } from '@caotang/import-html';
export { splitFrontMatter, mapFrontMatter, mapScalarFields } from './frontmatter.js';
export type { MarkdownSceneFacts, MappedFrontMatter, FrontMatterFormat } from './frontmatter.js';
export { naturalCompare } from './order.js';
export type { MarkdownFileFacts, MarkdownImport, MarkdownError, MarkdownResult, MarkdownReadOptions } from './types.js';

/** Decode a Markdown file's bytes, or return the refusal the decoder gave. */
function decodedText(bytes: Uint8Array, encoding: MarkdownReadOptions['encoding']): { ok: true; text: string } | { ok: false; error: MarkdownError } {
  const decoded = decodePlainText(bytes, encoding ? { encoding } : {});
  if (decoded.status === 'ask') return { ok: false, error: { kind: 'ask-encoding', suggested: decoded.suggested } };
  if (decoded.status === 'too-large') return { ok: false, error: { kind: 'too-large', bytes: decoded.bytes, limit: decoded.limit } };
  if (decoded.status === 'too-many-lines') return { ok: false, error: { kind: 'too-many-lines', lines: decoded.lines, limit: decoded.limit } };
  return { ok: true, text: decoded.text };
}

/** Read one Markdown file's bytes into blocks and front-matter facts. */
export function readMarkdownFile(bytes: Uint8Array, fileName: string, options: MarkdownReadOptions = {}): MarkdownResult {
  const decoded = decodedText(bytes, options.encoding);
  if (!decoded.ok) return { ok: false, error: decoded.error };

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
    const decoded = decodedText(read.value, options.encoding);
    if (!decoded.ok) return { ok: false, error: decoded.error };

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
