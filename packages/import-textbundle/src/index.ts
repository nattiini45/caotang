/**
 * @caotang/import-textbundle: the TextBundle and TextPack reader (#282, epic #263).
 *
 * TextBundle (a `.textbundle` folder) and TextPack (its zip) are the open interchange of the Apple writing apps: Markdown plus
 * `assets/` plus `info.json`. This is a thin layer over the Markdown reader (#280): it finds the bundle's text and info, names the
 * app, applies that app's comments, tags and Content Blocks, and hands the body to the Markdown reader. No DOM, no third-party
 * dependencies: it runs on the main thread, in a `'self'` Worker and in Node.
 *
 * Its pieces live beside it: apps.ts (app detection and comment/tag/date mappings), bundles.ts (bundle discovery,
 * reading and note descriptors), content-files.ts (container text files for Content Blocks), pictures.ts (picture
 * resolution), ia.ts (iA Writer Content Blocks) and types.ts (the public shapes). This module orchestrates the read.
 */

import type { ImportBlock, ImportDocument } from '@caotang/import-core';
import { baseOf } from '@caotang/import-core';
import { dropUnresolvedPictures } from '@caotang/import-html';
import { naturalCompare, readMarkdownFile, type MarkdownFileFacts } from '@caotang/import-markdown';
import { decodePlainText } from '@caotang/import-read/text';
import type { ImportArchive } from '@caotang/import-read/zip';

import { bundleFilesOf, bundleNote, fallbackTitle, fountainError, readBundle, type BundleFiles, type MappedBundle } from './bundles.js';
import { scopedTextFiles, textFilesOf } from './content-files.js';
import { contentBlockRefs, expandContentBlocks } from './ia.js';
import { resolveBundleImages } from './pictures.js';
import type { TextBundleImport, TextBundleInspection, TextBundleNote, TextBundleNotice, TextBundleReadOptions, TextBundleResult } from './types.js';

export { contentBlockRefs, csvCells, csvParagraphs, expandContentBlocks, iaAuthorship, kindOfBlock } from './ia.js';
export type { ContentBlockRef, ContentBlockExpansion } from './ia.js';
export { appOf, bearTags, bundleDates, ulyssesComments } from './apps.js';
export type {
  TextBundleApp,
  TextBundleError,
  TextBundleImport,
  TextBundleInspection,
  TextBundleNote,
  TextBundleNotice,
  TextBundleReadOptions,
  TextBundleResult,
} from './types.js';

/**
 * Classify a bundle without parsing its Markdown: only a Fountain-only bundle leaves this import. An undecodable or oversized
 * Fountain body stays `markdown` here so the ordinary read names the same cap or encoding refusal in the preview.
 */
export async function inspectTextBundle(archive: ImportArchive): Promise<TextBundleInspection> {
  const bundles = await bundleFilesOf(archive);
  // Only a lone Fountain bundle leaves this import. A mixed container stays here so every note beside it is kept.
  if (bundles.length !== 1 || bundles[0]?.kind !== 'fountain') return { kind: 'markdown' };
  const read = await archive.read((bundles[0] as BundleFiles).textPath);
  if (!read.ok) return { kind: 'markdown' };
  const decoded = decodePlainText(read.value);
  return decoded.status === 'decoded' ? { kind: 'fountain', text: decoded.text } : { kind: 'markdown' };
}

/**
 * Read a TextBundle, a TextPack, a Ulysses group export or a Bear `.bear2bk` opened as an archive. One bundle is one document; many
 * bundles become one document with a chapter per note, in the container's order.
 */
export async function readTextBundle(archive: ImportArchive, options: TextBundleReadOptions = {}): Promise<TextBundleResult> {
  const paths = archive.entries.map((e) => e.path);
  const bundles = await bundleFilesOf(archive);
  if (bundles.length === 0) return { ok: false, error: { kind: 'no-text' } };
  // A lone Fountain bundle keeps the existing screenplay importer. In a mixed container the Fountain bundle is one note beside
  // the Markdown notes, because diverting the whole container would silently drop them.
  if (bundles.length === 1 && bundles[0]?.kind === 'fountain') return fountainError(archive, (bundles[0] as BundleFiles).textPath);

  const mapped: MappedBundle[] = [];
  for (const files of bundles) {
    const read = await readBundle(archive, files);
    if (!read.ok) return read;
    mapped.push(read.value);
  }
  const app = mapped.find((bundle) => bundle.app !== 'generic')?.app ?? 'generic';
  const container: TextBundleImport['container'] = options.bearBackup === true ? 'bear-backup' : mapped.length === 1 ? 'single' : app === 'bear' ? 'bear-backup' : 'group';

  // A Bear backup reads in the order the notes were written; every other container keeps its folder order.
  const order = container === 'bear-backup'
    ? [...mapped].sort((a, b) => (a.created ?? '').localeCompare(b.created ?? '') || naturalCompare(a.files.textPath, b.files.textPath))
    : mapped;

  // iA Writer's Content Blocks name files in the container. Read them only when a body names one.
  const needsFiles = order.some((bundle) => bundle.app === 'ia-writer' && bundle.kind === 'markdown' && contentBlockRefs(bundle.text).length > 0);
  const textFiles = needsFiles ? await textFilesOf(archive, paths) : new Map<string, string>();

  const notices: TextBundleNotice[] = [];
  const blocks: ImportBlock[] = [];
  const footnotes: NonNullable<ImportDocument['footnotes']> = [];
  const losses: NonNullable<ImportDocument['losses']> = [];
  const assets: NonNullable<ImportDocument['assets']> = [];
  const frontMatter: Record<string, MarkdownFileFacts> = {};
  const assetData = new Map<string, Uint8Array>();
  const notes: TextBundleNote[] = [];
  const imageTargets = new Map<string, { target: string; dir: string }>();
  const plainTargets = new Map<string, string>();
  const remoteRefs = new Set<string>();
  let ulyssesCount = 0;
  let tagCount = 0;
  let dateCount = 0;
  let blockCount = 0;
  let csvCount = 0;
  let authorship = false;
  let fountainCount = 0;
  const missing: string[] = [];
  const unsupported: string[] = [];
  let title = '';

  for (const [index, bundle] of order.entries()) {
    let text = bundle.text;
    if (needsFiles && bundle.app === 'ia-writer' && bundle.kind === 'markdown' && contentBlockRefs(text).length > 0) {
      const expanded = expandContentBlocks(text, scopedTextFiles(textFiles, paths, bundle.files.dir));
      text = expanded.body;
      blockCount += expanded.included.length + expanded.images.length;
      csvCount += expanded.csv.length;
      authorship = authorship || expanded.authorship > 0;
      missing.push(...expanded.missing);
      unsupported.push(...expanded.unsupported);
    }

    // A lone bundle keeps its file name as the unit; a container's notes are keyed by their own path.
    const unit = container === 'single' ? baseOf(bundle.files.textPath) : bundle.files.textPath;

    if (bundle.kind === 'fountain') {
      const noteTitle = bundle.title !== '' ? bundle.title : fallbackTitle(bundle);
      if (title === '') title = noteTitle;
      if (container !== 'single') blocks.push({ kind: 'heading', level: 1, text: noteTitle, md: `# ${noteTitle}`, src: { sourceUnit: unit } });
      // One `other` block keeps the script's exact line breaks together; the splitter cannot split inside it, and the preview
      // source marks the document it becomes as a screenplay.
      if (text.trim() !== '') blocks.push({ kind: 'other', md: text, src: { sourceUnit: unit } });
      fountainCount += 1;
      notes.push(bundleNote(bundle, unit, noteTitle, 'fountain'));
      continue;
    }

    const markdown = readMarkdownFile(new TextEncoder().encode(text), unit, container === 'single' ? {} : { tokenNamespace: String(index) });
    if (!markdown.ok) {
      const error = markdown.error;
      if (error.kind === 'ask-encoding') return { ok: false, error: { kind: 'ask-encoding' } };
      if (error.kind === 'too-large') return { ok: false, error: { kind: 'too-large', bytes: error.bytes, limit: error.limit } };
      if (error.kind === 'too-many-lines') return { ok: false, error: { kind: 'too-many-lines', lines: error.lines, limit: error.limit } };
      return { ok: false, error: { kind: 'no-text' } };
    }
    const value = markdown.value;
    const markdownFallback = baseOf(bundle.files.textPath).replace(/\.(md|markdown|mdown|mkd)$/i, '');
    const noteTitle = bundle.title !== '' ? bundle.title : value.title === markdownFallback ? fallbackTitle(bundle) : value.title;
    if (title === '') title = noteTitle;

    const facts = value.frontMatter[unit];
    if (facts !== undefined) {
      if (bundle.keywords.length > 0) facts.scene.keywords = [...(facts.scene.keywords ?? []), ...bundle.keywords];
      if (bundle.notes.length > 0) facts.notes = facts.notes === '' ? bundle.notes.join('\n\n') : `${facts.notes}\n\n${bundle.notes.join('\n\n')}`;
      frontMatter[unit] = facts;
    }

    const labelOf = new Map<string, string>();
    for (const fn of value.document.footnotes ?? []) labelOf.set(fn.label, container === 'single' ? fn.label : `${index + 1}-${fn.label}`);
    const unitBlocks = value.document.blocks.map((block) => {
      if (container === 'single' || (block.kind !== 'heading' && block.kind !== 'para' && block.kind !== 'other')) return block;
      let md = block.md;
      for (const [label, namespaced] of labelOf) md = md.split(`[^${label}]`).join(`[^${namespaced}]`);
      if (block.kind === 'other') return { ...block, md };
      let blockText = block.text;
      for (const [label, namespaced] of labelOf) blockText = blockText.split(`[^${label}]`).join(`[^${namespaced}]`);
      return { ...block, md, text: blockText };
    });
    const offset = blocks.length;
    // Each note of a container is a chapter of its own, named as the app named it.
    if (container !== 'single') blocks.push({ kind: 'heading', level: 1, text: noteTitle, md: `# ${noteTitle}`, src: { sourceUnit: unit } });
    blocks.push(...unitBlocks);
    for (const fn of value.document.footnotes ?? []) footnotes.push({ ...fn, label: labelOf.get(fn.label) ?? fn.label, blockIndex: fn.blockIndex + offset });
    losses.push(...(value.document.losses ?? []));
    for (const asset of value.document.assets ?? []) assets.push(asset);
    for (const [token, target] of value.imageTargets) {
      imageTargets.set(token, { target, dir: bundle.files.dir });
      plainTargets.set(token, target);
      if (/^https?:\/\//i.test(target) || target.startsWith('//')) remoteRefs.add(token);
    }

    ulyssesCount += bundle.notes.length;
    tagCount += bundle.keywords.length;
    if (bundle.created !== undefined || bundle.modified !== undefined) dateCount += 1;
    authorship = authorship || bundle.authorship;
    notes.push(bundleNote(bundle, unit, noteTitle, 'markdown'));
  }

  const refused = await resolveBundleImages(archive, paths, assets, imageTargets, assetData);

  if (ulyssesCount > 0) notices.push({ kind: 'ulysses-comments', count: ulyssesCount });
  if (tagCount > 0) notices.push({ kind: 'bear-tags', count: tagCount });
  if (authorship) notices.push({ kind: 'ia-authorship' });
  if (blockCount > 0) notices.push({ kind: 'ia-content-blocks', count: blockCount });
  if (csvCount > 0) notices.push({ kind: 'ia-csv', count: csvCount });
  if (missing.length > 0) notices.push({ kind: 'ia-block-missing', paths: [...new Set(missing)] });
  if (unsupported.length > 0) notices.push({ kind: 'ia-block-unsupported', paths: [...new Set(unsupported)] });
  if (dateCount > 0) notices.push({ kind: 'bear-dates', count: dateCount });
  if (fountainCount > 0) notices.push({ kind: 'fountain-bundles', count: fountainCount });

  // Footnote bodies are Markdown too, so an image named only there is rewritten as faithfully as one in a paragraph.
  const footnoteBlocks = footnotes.map((fn) => ({ kind: 'para' as const, md: fn.md, text: fn.md }));
  const dropped = dropUnresolvedPictures([...blocks, ...footnoteBlocks], new Set(assetData.keys()), plainTargets, refused, remoteRefs);
  losses.push(...dropped.losses);
  const keptBlocks = dropped.blocks.slice(0, blocks.length);
  const keptFootnotes = footnotes.map((fn, index) => {
    const rewritten = dropped.blocks[blocks.length + index];
    return rewritten !== undefined && rewritten.kind === 'para' ? { ...fn, md: rewritten.md } : fn;
  });
  const keptAssets = assets.filter((asset) => assetData.has(asset.ref));
  const document: ImportDocument = { blocks: keptBlocks, footnotes: keptFootnotes, losses, assets: keptAssets, ...(title === '' ? {} : { metadata: { title } }) };
  return { ok: true, value: { document, frontMatter, title, assetData, app, notices, bundles: notes, container } };
}
