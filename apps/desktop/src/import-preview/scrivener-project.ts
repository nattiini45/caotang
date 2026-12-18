/**
 * The Scrivener project's preview shaping (#275, #276, #278): the pure half of the Scrivener import. A read
 * `ScrivenerImport` becomes the proposed nested tree, the synopsis, notes, labels, statuses, keywords and custom
 * metadata each node carries, snapshots as Research documents, codex rows for the folders the writer maps, the
 * colour map for vocabulary terms and the words of every loss and refusal. No Worker, no React: `scrivener-source.ts`
 * reads the project, owns the Worker host, options and chips, and calls this module's shaping functions for each plan.
 */

/* lingui-set comment="The Scrivener import. Interpolated values: file (the file's name), title, count, value and size." */

import { t } from '@lingui/core/macro';
import type { ScrivenerError, ScrivenerImport, ScrivenerLoss, ScrivenerNode } from '@caotang/import-scrivener';
import { IMPORT_TREE_TITLE_MAX } from '@caotang/bus';

import type { PreviewBlock, PreviewCodexRow, PreviewNode, PreviewPicture, PreviewSettings } from './model.js';
import { flattenTree } from './shape.js';
import { wordsIn } from './source-factory.js';

export const TRASH_OPTION = 'include-trash';
export const MEDIA_STUBS_OPTION = 'media-stubs';
export const PICTURES_OPTION = 'pictures';
export const COLLECTIONS_OPTION = 'collections-as-keywords';
export const DATE_DAYS_OPTION = 'date-fields-as-story-days';
export const SNAPSHOTS_OPTION = 'scrivener-snapshots';
export const SNAPSHOT_CAP_CHIP = 'scrivener-snapshot-cap';
export const codexChipId = (id: string): string => `scrivener-codex-${id}`;

export function hexOfScrivenerColor(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  const parts = raw.trim().split(/\s+/).map((part) => Number.parseFloat(part));
  if (parts.length < 3 || parts.some((part) => !Number.isFinite(part) || part < 0 || part > 1)) return undefined;
  return `#${parts.slice(0, 3).map((part) => Math.round(part * 255).toString(16).padStart(2, '0')).join('')}`;
}

export function colorMap(entries: readonly { readonly name: string; readonly color?: string }[]): Record<string, string> {
  return Object.fromEntries(entries.flatMap((entry) => {
    const color = hexOfScrivenerColor(entry.color);
    return color === undefined ? [] : [[entry.name, color]];
  }));
}

export function scrivenerErrorText(error: ScrivenerError): string {
  switch (error.kind) {
    case 'not-scrivener': return t`This folder or zip does not hold a Scrivener project. Choose the .scriv folder, or a zip of it.`;
    case 'ambiguous-project': return t`This archive holds more than one Scrivener project. Zip one project and import it on its own.`;
    case 'unsupported-version': return error.version === '1' ? t`This is a Scrivener 1 project. Open it once in Scrivener 3, then import the saved project.` : t`This project is not in Scrivener 3 format. Open it once in Scrivener 3, then import the saved project.`;
    case 'bad-xml': return t`This Scrivener project file could not be read: ${{ message: error.message }}`;
    case 'archive': return t`This Scrivener project could not be read: ${{ message: error.message }}`;
    case 'empty': return t`This Scrivener project carries no manuscript or research documents.`;
  }
}

/** Each loss code's sentence; the parameter's name is the catalogue's placeholder. */
const LOSS_TEXT: Readonly<Record<string, (title: string, subject: string | undefined) => string>> = {
  media: (title) => t`“${title}” is a PDF, image or other media file; its bytes stay out.`,
  'compile-metadata': () => t`Section types, compile formats and compile settings stay out.`,
  truncated: (title, subject) =>
    subject === 'synopsis'
      ? t`The synopsis of “${title}” is longer than Caotang keeps; its end is left out.`
      : subject === 'notes'
        ? t`The notes of “${title}” are longer than Caotang keeps; their end is left out.`
        : t`“${title}” is too long; text after one million characters is left out.`,
  'unreadable-document': (title) => t`The text of “${title}” could not be read, so it is empty.`,
  'missing-document': (title) => t`“${title}” names no readable document file, so it is empty.`,
  comments: (title) => t`A linked comment or footnote in “${title}” could not be read; its anchor stays as text.`,
  snapshot: (title) => t`The snapshot “${title}” could not be read and stays out.`,
  'snapshot-index': (title) => t`The RTF text of the snapshot “${title}” is missing or unreadable; its plain index text is used instead.`,
  formatting: (title) => t`Some highlighting, colours and screenplay layout in “${title}” stay out.`,
};

export function scrivenerLossText(loss: ScrivenerLoss): string {
  const text = LOSS_TEXT[loss.code];
  return text === undefined ? (loss.value ?? loss.code) : text(loss.title ?? '', loss.subject);
}

export function dedupeLosses(losses: readonly { readonly message: string; readonly count?: number }[]): readonly { readonly message: string; readonly count?: number }[] {
  const byMessage = new Map<string, number>();
  for (const loss of losses) byMessage.set(loss.message, (byMessage.get(loss.message) ?? 0) + (loss.count ?? 1));
  return [...byMessage].map(([message, count]) => ({ message, ...(count === 1 ? {} : { count }) }));
}

function pushBodyBlocks(body: string, blocks: PreviewBlock[]): void {
  for (const line of body.split('\n')) {
    if (line.trim() === '') continue;
    if (line.startsWith('#')) blocks.push({ kind: 'heading', text: line.replace(/^#+\s*/, '') });
    else if (line === '***') blocks.push({ kind: 'break', text: line });
    else blocks.push({ kind: 'para', text: line });
  }
}

interface Converted {
  readonly nodes: readonly PreviewNode[];
  readonly media: readonly PreviewNode[];
  readonly scenes: number;
  readonly chapters: number;
  readonly parts: number;
  readonly pictures: number;
}

interface CodexCandidate {
  readonly node: ScrivenerNode;
  readonly kind: 'character' | 'place' | 'item';
}

/** The manuscript and research nodes, with Trash's when it is included, flattened. */
export const projectNodes = (read: ScrivenerImport, withTrash: boolean): ScrivenerNode[] => flattenTree([...read.manuscript, ...read.research, ...(withTrash ? read.trashNodes : [])]);

function codexKindOf(node: ScrivenerNode): 'character' | 'place' | 'item' | undefined {
  if (node.type !== 'folder') return undefined;
  const title = node.title.trim().toLowerCase();
  const icon = (node.icon ?? '').toLowerCase();
  const childIcon = node.children.map((child) => (child.icon ?? '').toLowerCase()).join('\n');
  if (['characters', 'cast', 'people'].includes(title) || icon.includes('character') || /character sheet/.test(childIcon) || node.templateKind === 'character') return 'character';
  if (['places', 'locations', 'settings'].includes(title) || icon.includes('location') || /location sheet/.test(childIcon) || node.templateKind === 'place') return 'place';
  if (['items', 'objects'].includes(title) || node.templateKind === 'item') return 'item';
  return undefined;
}

/** Top-level non-Draft folders and direct Research children whose title, sheet icons or templates make them codex candidates (#276). */
export function codexCandidates(read: ScrivenerImport | null): CodexCandidate[] {
  if (read === null) return [];
  const out: CodexCandidate[] = [];
  for (const node of read.research) {
    const kind = codexKindOf(node);
    if (kind !== undefined) out.push({ node, kind });
    if (node.title.trim().toLowerCase() !== 'research') continue;
    for (const child of node.children) {
      const childKind = codexKindOf(child);
      if (childKind !== undefined) out.push({ node: child, kind: childKind });
    }
  }
  return out;
}

export function candidateAction(candidate: CodexCandidate, settings: PreviewSettings): 'character' | 'place' | 'item' | 'research' | 'skip' {
  const value = settings.chips[codexChipId(candidate.node.id)] ?? candidate.kind;
  return value === 'character' || value === 'place' || value === 'item' || value === 'research' || value === 'skip' ? value : candidate.kind;
}

/** Remove a candidate folder from the ordinary tree when the writer maps it to codex or skips it. */
export function withoutMappedCodexFolders(nodes: readonly ScrivenerNode[], candidates: readonly CodexCandidate[], settings: PreviewSettings): ScrivenerNode[] {
  const byId = new Map(candidates.map((candidate) => [candidate.node.id, candidate]));
  const keep = (list: readonly ScrivenerNode[]): ScrivenerNode[] => list.flatMap((node) => {
    const candidate = byId.get(node.id);
    return candidate !== undefined && candidateAction(candidate, settings) !== 'research' ? [] : [{ ...node, children: keep(node.children) }];
  });
  return keep(nodes);
}

const povField = (title: string): boolean => {
  const clean = title.trim().toLowerCase();
  return /^(?:pov|point of view|viewpoint)$/.test(clean) || /\bpov character\b/.test(clean);
};
const dateValue = (value: string): number | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (match === null) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const at = Date.UTC(year, month - 1, day);
  return new Date(at).getUTCFullYear() === year && new Date(at).getUTCMonth() === month - 1 && new Date(at).getUTCDate() === day ? at : undefined;
};

export function dateAnchor(nodes: readonly ScrivenerNode[]): number | undefined {
  const dates = flattenTree(nodes).flatMap((node) => node.customMetadata.flatMap((field) => {
    if (node.type !== 'text' || field.type !== 'Date') return [];
    const date = dateValue(field.value);
    return date === undefined ? [] : [date];
  }));
  return dates.length === 0 ? undefined : Math.min(...dates);
}

/** Custom fields, collections, bookmarks and references as preview metadata. Nothing is silently dropped. */
function metadataAdditions(node: ScrivenerNode, settings: PreviewSettings, anchor: number | undefined, sceneFields = true): { notes: string[]; keywords: string[]; sceneMeta: NonNullable<PreviewNode['sceneMeta']> } {
  const notes: string[] = [];
  const keywords: string[] = [];
  const sceneMeta: NonNullable<PreviewNode['sceneMeta']> = {};
  const customLines: string[] = [];
  for (const field of node.customMetadata) {
    if (sceneFields && node.type === 'text' && povField(field.title)) {
      sceneMeta.pov = field.value;
      continue;
    }
    const date = field.type === 'Date' ? dateValue(field.value) : undefined;
    if (sceneFields && node.type === 'text' && field.type === 'Date' && settings.options[DATE_DAYS_OPTION] === true && date !== undefined && anchor !== undefined) {
      sceneMeta.dayOffset = Math.round((date - anchor) / 86_400_000);
      continue;
    }
    customLines.push(`${field.title}: ${field.value}`);
  }
  if (customLines.length > 0) notes.push(customLines.join('\n'));
  if (settings.options[COLLECTIONS_OPTION] !== false) keywords.push(...node.collections.map((name) => `collection:${name}`));
  const referenceLines: string[] = [];
  if (node.bookmarked) referenceLines.push(t`- Scrivener bookmark`);
  for (const reference of node.references) {
    if (reference.destination !== undefined) {
      let safe = false;
      try {
        const url = new URL(reference.destination);
        safe = (url.protocol === 'http:' || url.protocol === 'https:') && !/[\s<>"]/.test(reference.destination);
      } catch {
        safe = false;
      }
      referenceLines.push(safe ? `- ${reference.title || reference.destination} <${reference.destination}>` : `- ${reference.title || reference.destination} (${reference.destination})`);
    }
    else referenceLines.push(`- ${reference.title || reference.binderId || 'Internal reference'}`);
  }
  if (referenceLines.length > 0) notes.push(['References:', ...referenceLines].join('\n'));
  return { notes, keywords, sceneMeta };
}

export const countPreviewDocuments = (nodes: readonly PreviewNode[]): number => nodes.reduce((sum, node) => sum + (node.role === 'part' || node.role === 'chapter' ? 0 : 1) + countPreviewDocuments(node.children ?? []), 0);

function firstPictureRef(node: ScrivenerNode): string | undefined {
  const own = /!\[[^\]]*\]\((import:[^)\s]+)/.exec(node.body ?? '')?.[1];
  if (own !== undefined) return own;
  for (const child of node.children) {
    const found = firstPictureRef(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** How many snapshots the whole project, Trash included, carries, and their words. */
export function snapshotTotals(read: ScrivenerImport): { count: number; words: number } {
  const snapshots = projectNodes(read, true).flatMap((node) => node.snapshots);
  return { count: snapshots.length, words: snapshots.reduce((sum, snapshot) => sum + snapshot.words, 0) };
}

function snapshotCap(settings: PreviewSettings): number | undefined {
  const value = Number.parseInt(settings.chips[SNAPSHOT_CAP_CHIP] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Each document with the snapshots the settings keep: none with snapshots off, the newest few with a cap, Trash's only when chosen. */
export function keptSnapshots(read: ScrivenerImport, settings: PreviewSettings): { readonly node: ScrivenerNode; readonly kept: ScrivenerNode['snapshots'] }[] {
  if (settings.options[SNAPSHOTS_OPTION] === false) return [];
  const cap = snapshotCap(settings);
  return projectNodes(read, settings.options[TRASH_OPTION] === true).map((node) => ({ node, kept: cap === undefined ? node.snapshots : node.snapshots.slice(-cap) }));
}

export function includedSnapshotKeys(read: ScrivenerImport, settings: PreviewSettings): ReadonlySet<string> {
  return new Set(keptSnapshots(read, settings).flatMap(({ kept }) => kept.map((snapshot) => snapshot.scanKey)));
}

export function snapshotLossIncluded(loss: ScrivenerLoss, settings: PreviewSettings, trashDocumentIds: ReadonlySet<string>): boolean {
  if (loss.snapshotKey === undefined) return true;
  if (settings.options[SNAPSHOTS_OPTION] === false) return false;
  if (settings.options[TRASH_OPTION] !== true && loss.snapshotDocumentId !== undefined && trashDocumentIds.has(loss.snapshotDocumentId)) return false;
  const cap = snapshotCap(settings);
  if (cap === undefined) return true;
  return loss.snapshotOrdinal !== undefined && loss.snapshotCount !== undefined && loss.snapshotOrdinal >= loss.snapshotCount - cap;
}

function emptyNode(id: string, type: 'folder' | 'text', title: string): ScrivenerNode {
  return { id, type, title, words: 0, keywords: [], customMetadata: [], references: [], collections: [], bookmarked: false, includeInCompile: true, snapshots: [], children: [] };
}

function boundedSnapshotTitle(title: string, date: string): string {
  const suffix = ` — ${date}`;
  const room = IMPORT_TREE_TITLE_MAX - [...suffix].length;
  return [...`${[...title].slice(0, Math.max(0, room)).join('')}${suffix}`].slice(0, IMPORT_TREE_TITLE_MAX).join('');
}

/** Snapshots have no durable per-document history target in Caotang, so they become ordinary Research documents (#278). */
export function snapshotResearch(read: ScrivenerImport, settings: PreviewSettings): ScrivenerNode[] {
  const groups: ScrivenerNode[] = [];
  for (const { node, kept } of keptSnapshots(read, settings)) {
    if (node.snapshots.length === 0) continue;
    const children = kept.map((snapshot, index) => ({
      ...emptyNode(`scrivener-snapshot-${node.id}-${index}`, 'text', boundedSnapshotTitle(snapshot.title, snapshot.date)),
      body: snapshot.body,
      words: snapshot.words,
      ...(snapshot.notes === undefined ? {} : { notes: snapshot.notes }),
    }));
    groups.push({ ...emptyNode(`scrivener-snapshots-of-${node.id}`, 'folder', node.title), children });
  }
  return groups.length === 0 ? [] : [{ ...emptyNode('scrivener-snapshots', 'folder', t`Snapshots`), children: groups }];
}

/** The preview documents that are snapshots. */
export const snapshotDocuments = (nodes: readonly PreviewNode[]): PreviewNode[] => flattenTree(nodes).filter((node) => node.id.startsWith('scrivener-scrivener-snapshot-'));

export function codexRowsFor(read: ScrivenerImport | null, settings: PreviewSettings): PreviewCodexRow[] {
  if (read === null) return [];
  const rows: PreviewCodexRow[] = [];
  for (const candidate of codexCandidates(read)) {
    const action = candidateAction(candidate, settings);
    if (action === 'research' || action === 'skip') continue;
    const items = flattenTree(candidate.node.children).filter((node) => node.type === 'text');
    for (const item of items) {
      const bodyText = item.body ?? '';
      const descriptionText = [item.synopsis ?? '', bodyText].filter((part) => part !== '').join('\n\n');
      const cut = [...descriptionText].length > 2_000;
      const description = [...descriptionText].slice(0, cut ? 1_998 : 2_000).join('');
      const pageBody = [`# ${item.title}`, item.synopsis ?? '', bodyText, item.notes ?? ''].filter((part) => part !== '').join('\n\n');
      const additions = metadataAdditions(item, settings, undefined, false);
      const fullPageBody = [pageBody, ...additions.notes].filter((part) => part !== '').join('\n\n');
      const keywords = [...new Set([...item.keywords, ...additions.keywords])];
      const visual = firstPictureRef(item);
      rows.push({
        id: `scrivener-codex-${item.id}`,
        name: item.title,
        type: action === 'place' ? 'location' : action === 'item' ? 'object' : action,
        ...(description === '' ? {} : { description: cut ? `${description} …` : description }),
        ...(keywords.length === 0 ? {} : { keywords }),
        ...(visual === undefined ? {} : { visualRefs: [visual] }),
        page: { title: item.title, body: fullPageBody },
        preferPage: true,
      });
    }
  }
  return rows;
}


export function convertProject(nodes: readonly ScrivenerNode[], blocks: PreviewBlock[], researchTop: boolean, withPictures: boolean, settings: PreviewSettings, anchor: number | undefined, sceneFields: boolean): Converted {
  const media: PreviewNode[] = [];
  let scenes = 0;
  let chapters = 0;
  let parts = 0;
  let picturesCount = 0;
  /** A node's notes, keywords, synopsis and fields with its metadata additions; `notes` is the joined text. */
  const facts = (node: ScrivenerNode) => {
    const additions = metadataAdditions(node, settings, anchor, sceneFields);
    const notes = [node.notes ?? '', ...additions.notes].filter((part) => part !== '').join('\n\n');
    const keywords = [...new Set([...node.keywords, ...additions.keywords])];
    return {
      notes,
      sceneMeta: additions.sceneMeta,
      shared: {
        ...(notes === '' ? {} : { notes }),
        ...(node.synopsis === undefined ? {} : { synopsis: node.synopsis }),
        ...(keywords.length === 0 ? {} : { keywords }),
        ...(node.status === undefined && node.label === undefined ? {} : { fields: { ...(node.status === undefined ? {} : { Status: node.status }), ...(node.label === undefined ? {} : { Label: node.label }) } }),
      },
    };
  };
  const makeAll = (list: readonly ScrivenerNode[], topResearch: boolean): PreviewNode[] => list.flatMap((node) => {
    const made = make(node, topResearch);
    return made === undefined ? [] : [made];
  });
  const make = (node: ScrivenerNode, topResearch: boolean): PreviewNode | undefined => {
    const start = blocks.length;
    const { notes, sceneMeta, shared } = facts(node);
    if (node.type === 'media') {
      media.push({ id: `scrivener-media-${node.id}`, role: 'back', title: node.title, startBlock: start, endBlock: start, words: wordsIn(`${node.synopsis ?? ''} ${notes}`), ...shared, place: 'research' });
      return undefined;
    }
    const body = node.body !== undefined && !withPictures ? node.body.replace(/!\[([^\]]*)\]\(import:[^)]+\)/g, (_match, alt: string) => alt) : node.body;
    if (body !== undefined) pushBodyBlocks(body, blocks);
    const children = makeAll(node.children ?? [], false);
    const endBlock = Math.max(start, blocks.length - 1);
    const folder = node.type === 'folder' || children.length > 0;
    const nestedFolder = (node.children ?? []).some((child) => child.type === 'folder');
    if (folder) {
      if (nestedFolder) parts += 1;
      else chapters += 1;
    } else scenes += 1;
    if (withPictures) picturesCount += (node.body?.match(/!\[[^\]]*\]\(import:/g) ?? []).length;
    return {
      id: `scrivener-${node.id}`,
      role: folder ? (nestedFolder ? 'part' : 'chapter') : 'scene',
      title: node.title,
      startBlock: start,
      endBlock,
      words: wordsIn(body ?? ''),
      ...(children.length === 0 ? {} : { children }),
      ...(body === undefined ? {} : { body }),
      ...shared,
      ...(Object.keys(sceneMeta).length === 0 ? {} : { sceneMeta }),
      ...(node.includeInCompile ? {} : { excludeFromCompile: true }),
      ...(topResearch ? { place: 'research' as const } : {}),
    };
  };
  return { nodes: makeAll(nodes, researchTop), media, scenes, chapters, parts, pictures: picturesCount };
}

/** The pictures a Scrivener read carries, each with its staged bytes behind its import ref. */
export function scrivenerPictures(read: ScrivenerImport | null): PreviewPicture[] {
  if (read === null) return [];
  return read.assets.flatMap((asset) => {
    const data = read.assetData.get(asset.ref);
    if (data === undefined) return [];
    return [{ ref: asset.ref, name: asset.name ?? asset.ref.slice('import:'.length), bytes: data.length, data: () => data }];
  });
}
