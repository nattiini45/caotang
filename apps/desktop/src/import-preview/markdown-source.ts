/**
 * **Import Markdown…** through the shared preview (import-markdown.md, issue #280): the Markdown reader
 * (`@caotang/import-markdown`) turns a file, folder or zip into blocks and per-file front-matter facts, and the splitter source
 * shows them. The front matter's scene facts (synopsis, keywords, point of view, day, story part, notes) are attached to the scene
 * they came from; every other key is kept in notes. Nothing is written until Import, which commits one `binder.importTree`.
 *
 * The reader runs in the preview's `'self'` Worker host (reader-host.ts). Loaded on first use by the Import Markdown action
 * (ManuscriptImport.tsx), with the reader host and the splitter, so the first load carries neither.
 */
/* lingui-set comment="The Markdown import. Interpolated values: file (the file's name), count (pictures), size (megabytes)" */

import { plural, t } from '@lingui/core/macro';
import type { MarkdownImport, MarkdownError } from '@caotang/import-markdown';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewNode, PreviewOption, PreviewPicture, PreviewReportList, ScanExtra } from './model.js';
import { ReaderHost } from './reader-host.js';
import type { ReaderOpen } from './reader-protocol.js';
import { splitterPreviewSource } from './splitter-source.js';

export const MARKDOWN_OPTIONS = { pictures: 'pictures' } as const;

/** Why the reader stopped, in words. */
export function markdownErrorText(error: MarkdownError): string {
  switch (error.kind) {
    case 'ask-encoding':
      return t`Its text encoding could not be recognised. Save it as UTF-8 and import it again.`;
    case 'too-large':
      return t`It is larger than a Markdown import reads.`;
    case 'too-many-lines':
      return t`It has more lines than a Markdown import reads.`;
    case 'no-markdown':
      return t`It holds no Markdown files.`;
    case 'archive':
      return error.message;
  }
}

function withFacts(node: PreviewNode, facts: MarkdownImport['frontMatter'][string]): PreviewNode {
  const { scene, notes } = facts;
  const fields: Record<string, string | readonly string[]> = { ...(node.fields ?? {}) };
  if (scene.status !== undefined) fields['status'] = scene.status;
  if (scene.label !== undefined) fields['label'] = scene.label;
  const sceneMeta = { ...(node.sceneMeta ?? {}) };
  if (scene.pov !== undefined) sceneMeta.pov = scene.pov;
  if (scene.dayOffset !== undefined) sceneMeta.dayOffset = scene.dayOffset;
  if (scene.storyPart !== undefined) sceneMeta.storyPart = scene.storyPart;
  return {
    ...node,
    ...(scene.synopsis === undefined ? {} : { synopsis: scene.synopsis }),
    ...(scene.keywords === undefined ? {} : { keywords: [...(node.keywords ?? []), ...scene.keywords] }),
    ...(notes === '' ? {} : { notes: node.notes === undefined || node.notes === '' ? notes : `${node.notes}\n\n${notes}` }),
    ...(Object.keys(sceneMeta).length === 0 ? {} : { sceneMeta }),
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
  };
}

/** Attach each scene's front-matter facts, keyed by the file its first block came from. */
function attachFacts(tree: readonly PreviewNode[], read: MarkdownImport): readonly PreviewNode[] {
  const attached = new Set<string>();
  const factsFor = (node: PreviewNode): PreviewNode => {
    const block = read.document.blocks[node.startBlock];
    const unit = block !== undefined && 'src' in block ? block.src?.sourceUnit : undefined;
    const leafScene = node.children === undefined && (node.role === 'scene' || node.role === 'text');
    const facts = unit === undefined || !leafScene || attached.has(unit) ? undefined : read.frontMatter[unit];
    const children = node.children === undefined ? undefined : node.children.map(factsFor);
    if (facts === undefined) return children === undefined ? node : { ...node, children };
    if (unit !== undefined) attached.add(unit);
    const withSceneFacts = withFacts(node, facts);
    return children === undefined ? withSceneFacts : { ...withSceneFacts, children };
  };
  return tree.map(factsFor);
}


/** The front-matter values the writer can map to the project's status and label vocabularies. */
function markdownFields(read: MarkdownImport | null) {
  if (read === null) return [];
  const values = (pick: (scene: MarkdownImport['frontMatter'][string]['scene']) => string | undefined): string[] =>
    Object.values(read.frontMatter).flatMap((facts) => {
      const value = pick(facts.scene);
      return value === undefined || value === '' ? [] : [value];
    });
  const fields = [];
  const statuses = values((scene) => scene.status);
  if (statuses.length > 0) fields.push({ key: 'status', count: statuses.length, samples: [...new Set(statuses)], suggested: 'status' as const });
  const labels = values((scene) => scene.label);
  if (labels.length > 0) fields.push({ key: 'label', count: labels.length, samples: [...new Set(labels)], suggested: 'label' as const });
  return fields;
}

/** Titles and file names are imported text too; the tree scan reads bodies, notes and synopses rather than titles. */
function markdownScanExtra(read: MarkdownImport | null): ScanExtra[] {
  if (read === null) return [];
  const titles = [...new Set([read.title, ...Object.keys(read.frontMatter)])].filter((title) => title !== '');
  return titles.length === 0 ? [] : [{ label: t`Titles`, text: titles.join('\n') }];
}

/** The import's own report: archive ordering, internet pictures by address, and files outside the import. */
function markdownReport(read: MarkdownImport | null, archive: boolean): PreviewReportList[] {
  if (read === null) return [];
  const lists: PreviewReportList[] = [];
  if (archive) {
    lists.push({
      heading: t`Markdown`,
      label: t`How the folder was read`,
      lines: [t`Each file is offered as a scene and each folder as a chapter, ordered by numeric prefix and then alphabetically; the order can be edited in the tree.`],
    });
  }
  if (read.remoteImages.length > 0) {
    lists.push({
      heading: t`Pictures`,
      label: t`Named on the internet`,
      lines: read.remoteImages,
    });
  }
  if (read.leftOut.length > 0) {
    const shown = read.leftOut.slice(0, 20);
    const rest = read.leftOut.length - shown.length;
    lists.push({
      heading: t`Not in this import`,
      label: t`Files that are neither Markdown nor pictures`,
      lines: rest > 0 ? [...shown, t`… and ${{ count: formatCount(rest) }} more`] : shown,
    });
  }
  return lists;
}


const withoutNumber = (name: string): string => name.replace(/^\d+[ \t._-]+/, '').trim() || name;
const fileTitle = (unit: string): string => withoutNumber((unit.split('/').pop() ?? unit).replace(/\.(md|markdown|mdown|mkd)$/i, ''));

/** Group the splitter's file chapters under the nested folder chapters the archive itself declares. */
export function shapeArchiveTree(tree: readonly PreviewNode[], read: MarkdownImport): readonly PreviewNode[] {
  const unitOf = (node: PreviewNode): string | undefined => {
    const block = read.document.blocks[node.startBlock];
    return block !== undefined && 'src' in block ? block.src?.sourceUnit : undefined;
  };
  const scenesOf = (node: PreviewNode, unit: string): PreviewNode[] => {
    const children = node.children ?? [];
    const scenes = children.flatMap((child) => {
      if (unitOf(child) !== unit) return [];
      if (child.role === 'scene' || child.role === 'text') return [child];
      return scenesOf(child, unit);
    });
    if (scenes.length === 1) return [{ ...scenes[0] as PreviewNode, title: fileTitle(unit) }];
    if (scenes.length > 1) return scenes;
    const synthetic = { ...node, id: `${node.id}-scene`, role: 'scene' as const, title: fileTitle(unit), children: undefined };
    const facts = read.frontMatter[unit];
    return [facts === undefined ? synthetic : withFacts(synthetic, facts)];
  };

  const wrappers: PreviewNode[] = [];
  const passthrough: PreviewNode[] = [];
  const collect = (nodes: readonly PreviewNode[]): void => {
    for (const node of nodes) {
      if (node.role === 'chapter' && unitOf(node) !== undefined) wrappers.push(node);
      else if (node.children !== undefined) collect(node.children);
      else passthrough.push(node);
    }
  };
  collect(tree);

  interface MutableFolder {
    readonly folder: true;
    readonly id: string;
    readonly title: string;
    readonly children: Array<MutableFolder | PreviewNode>;
  }
  const folders = new Map<string, MutableFolder>();
  const topChildren: Array<MutableFolder | PreviewNode> = [];
  const top = { children: topChildren };
  const folderFor = (parts: readonly string[]): MutableFolder => {
    let path = '';
    let siblings = top.children;
    if (parts.length === 0) {
      const root = folders.get('');
      if (root !== undefined) return root;
      const created: MutableFolder = { folder: true, id: 'markdown-folder-root', title: read.title, children: [] };
      folders.set('', created);
      siblings.push(created);
      return created;
    }
    let folder: MutableFolder | undefined;
    for (const part of parts) {
      path = path === '' ? part : `${path}/${part}`;
      folder = folders.get(path);
      if (folder === undefined) {
        folder = { folder: true, id: `markdown-folder-${path}`, title: withoutNumber(part), children: [] };
        folders.set(path, folder);
        siblings.push(folder);
      }
      siblings = folder.children;
    }
    return folder as MutableFolder;
  };

  for (const node of wrappers) {
    const unit = unitOf(node) ?? '';
    const parts = unit.split('/').slice(0, -1);
    const folder = folderFor(parts);
    folder.children.push(...scenesOf(node, unit));
  }

  const finalize = (folder: MutableFolder): PreviewNode => {
    const children = folder.children.map((child) => ('folder' in child ? finalize(child) : child));
    return {
      id: folder.id,
      role: 'chapter',
      title: folder.title,
      startBlock: Math.min(...children.map((node) => node.startBlock)),
      endBlock: Math.max(...children.map((node) => node.endBlock)),
      words: children.reduce((sum, node) => sum + node.words, 0),
      children,
    };
  };
  const shaped = topChildren.flatMap((child) => 'folder' in child && child.children.length > 0 ? [finalize(child)] : []);
  return [...passthrough, ...shaped].sort((a, b) => a.startBlock - b.startBlock);
}

/** A Markdown file, folder or zip in the preview, read in the Worker. */
function makeMarkdownSource(fileName: string, openReq: ReaderOpen): ImportPreviewSource {
  const host = new ReaderHost();
  let current: MarkdownImport | null = null;
  let loaded = false;

  const readAs = async (signal: AbortSignal): Promise<MarkdownImport> => {
    if (current !== null) return current;
    const reply = await host.read({ kind: 'read', reader: 'markdown' }, signal);
    if (reply.kind !== 'markdown') throw new Error(t`It is not a Markdown import.`);
    if (!reply.result.ok) throw new Error(markdownErrorText(reply.result.error));
    current = reply.result.value;
    return reply.result.value;
  };

  const pictures = (): PreviewPicture[] => {
    const read = current;
    if (read === null) return [];
    const alts = new Map<string, string>();
    for (const block of read.document.blocks) if (block.kind === 'image' && block.alt.trim() !== '') alts.set(block.assetRef, block.alt);
    return (read.document.assets ?? []).flatMap((asset) => {
      const data = read.assetData.get(asset.ref);
      if (data === undefined) return [];
      const alt = alts.get(asset.ref);
      return [{ ref: asset.ref, name: asset.name ?? asset.ref, bytes: data.length, ...(alt === undefined ? {} : { alt }), data: () => data }];
    });
  };

  const readerOptions = (): PreviewOption[] => {
    const shown = pictures();
    const count = shown.length;
    if (count === 0) return [];
    const megabytes = shown.reduce((sum, picture) => sum + picture.bytes, 0) / 1_000_000;
    return [{ id: MARKDOWN_OPTIONS.pictures, label: plural(count, { one: 'Import # picture', other: 'Import # pictures' }), checked: true, detail: t`About ${{ size: formatCount(Math.max(0.1, Math.round(megabytes * 10) / 10)) }} MB.` }];
  };

  const base = splitterPreviewSource({
    fileName,
    load: async (progress, signal) => {
      progress(t`Reading ${{ file: fileName }}…`);
      await host.open(openReq, signal);
      await readAs(signal);
      loaded = true;
    },
    prepare: async (_settings, signal) => {
      await readAs(signal);
      loaded = true;
    },
    prepared: () => loaded,
    dispose: () => host.dispose(),
    read: () => ({ doc: current?.document ?? { blocks: [] } }),
    readKey: () => 'markdown',
    readerOptions,
    picturesOption: MARKDOWN_OPTIONS.pictures,
    pictures,
    scanExtra: () => markdownScanExtra(current),
  });

  return {
    ...base,
    chips: () => openReq.reader === 'markdown' ? base.chips() : base.chips().map((chip) => (chip.id === 'chapters' ? { ...chip, value: 'unit' } : chip.id === 'scenes' ? { ...chip, value: 'none' } : chip)),
    fields: () => markdownFields(current),
    report: (preview) => [...(base.report?.(preview) ?? []), ...markdownReport(current, openReq.reader !== 'markdown')],
    plan: (settings, overrides) => {
      const plan = base.plan(settings, overrides);
      const read = current;
      if (read === null) return plan;
      const tree = attachFacts(plan.tree, read);
      if (openReq.reader === 'markdown') return { ...plan, tree };
      const shaped = shapeArchiveTree(tree, read);
      const countScenes = (nodes: readonly PreviewNode[]): number => nodes.reduce((sum, node) => sum + (node.children === undefined ? (node.role === 'scene' || node.role === 'text' ? 1 : 0) : countScenes(node.children)), 0);
      const countChapters = (nodes: readonly PreviewNode[]): number => nodes.reduce((sum, node) => sum + (node.role === 'chapter' ? 1 : 0) + (node.children === undefined ? 0 : countChapters(node.children)), 0);
      return { ...plan, tree: shaped, counts: { ...plan.counts, chapters: countChapters(shaped), scenes: countScenes(shaped) } };
    },
  };
}

/** A single `.md` file. */
export function markdownPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return makeMarkdownSource(fileName, { kind: 'open', reader: 'markdown', bytes, fileName });
}

/** A folder of Markdown files the writer picked: their paths, sizes and bytes. */
export function markdownFolderPreviewSource(fileName: string, files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[]): ImportPreviewSource {
  return makeMarkdownSource(fileName, { kind: 'open', reader: 'markdown-folder', files });
}

/** A zip of Markdown files. */
export function markdownZipPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return makeMarkdownSource(fileName, { kind: 'open', reader: 'markdown-zip', bytes });
}
