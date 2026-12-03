/**
 * **Import Scrivener project…** through the shared preview (#275): the `.scrivx` binder becomes the proposed nested tree,
 * `content.rtf` documents become prose, synopses, notes, labels, statuses and keywords land on their nodes, and PDFs/media are
 * named losses with optional Research stubs. Nothing is written until Import, which commits one `binder.importTree`.
 */
/* lingui-set comment="The Scrivener import. Interpolated values: file (the file's name), title, count, value and size." */

import { plural, t } from '@lingui/core/macro';
import type { ScrivenerError, ScrivenerImport, ScrivenerLoss, ScrivenerNode } from '@caotang/import-scrivener';
import { IMPORT_TREE_TITLE_MAX } from '@caotang/bus';
import { openZip } from '@caotang/import-read/zip';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewBlock, PreviewChip, PreviewCodexRow, PreviewNode, PreviewOption, PreviewPicture, PreviewPlan, PreviewSettings, ScanExtra } from './model.js';
import { ReaderHost } from './reader-host.js';
import type { ReaderOpen } from './reader-protocol.js';
import { SCRIVENER_ZIP_LIMITS, scrivenerMemberNeeded } from './scrivener-members.js';

const TRASH_OPTION = 'include-trash';
const MEDIA_STUBS_OPTION = 'media-stubs';
const PICTURES_OPTION = 'pictures';
const PROJECT_CHIP = 'scrivener-project';
const COLLECTIONS_OPTION = 'collections-as-keywords';
const DATE_DAYS_OPTION = 'date-fields-as-story-days';
const SNAPSHOTS_OPTION = 'scrivener-snapshots';
const SNAPSHOT_CAP_CHIP = 'scrivener-snapshot-cap';
const codexChipId = (id: string): string => `scrivener-codex-${id}`;


function hexOfScrivenerColor(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  const parts = raw.trim().split(/\s+/).map((part) => Number.parseFloat(part));
  if (parts.length < 3 || parts.some((part) => !Number.isFinite(part) || part < 0 || part > 1)) return undefined;
  return `#${parts.slice(0, 3).map((part) => Math.round(part * 255).toString(16).padStart(2, '0')).join('')}`;
}

function colorMap(entries: readonly { readonly name: string; readonly color?: string }[]): Record<string, string> {
  return Object.fromEntries(entries.flatMap((entry) => {
    const color = hexOfScrivenerColor(entry.color);
    return color === undefined ? [] : [[entry.name, color]];
  }));
}

const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;

export function scrivenerErrorText(error: ScrivenerError): string {
  switch (error.kind) {
    case 'not-scrivener': return t`This folder or zip does not hold a Scrivener project. Choose the .scriv folder, or a zip of it.`;
    case 'ambiguous-project': return t`This archive holds more than one Scrivener project. Zip one project and import it on its own.`;
    case 'unsupported-version': return error.version === '1' ? t`This is a Scrivener 1 project. Open it once in Scrivener 3, then import the saved project.` : t`This project is not in Scrivener 3 format. Open it once in Scrivener 3, then import the saved project.`;
    case 'bad-xml': {
      const message = error.message;
      return t`This Scrivener project file could not be read: ${message}`;
    }
    case 'archive': {
      const message = error.message;
      return t`This Scrivener project could not be read: ${message}`;
    }
    case 'empty': return t`This Scrivener project carries no manuscript or research documents.`;
  }
}

export function scrivenerLossText(loss: ScrivenerLoss): string {
  const title = loss.title ?? '';
  if (loss.code === 'media') return t`“${title}” is a PDF, image or other media file; its bytes stay out.`;
  if (loss.code === 'compile-metadata') return t`Section types, compile formats and compile settings stay out.`;
  if (loss.code === 'truncated') {
    if (loss.subject === 'synopsis') return t`The synopsis of “${title}” is longer than Caotang keeps; its end is left out.`;
    if (loss.subject === 'notes') return t`The notes of “${title}” are longer than Caotang keeps; their end is left out.`;
    return t`“${title}” is too long; text after one million characters is left out.`;
  }
  if (loss.code === 'unreadable-document') return t`The text of “${title}” could not be read, so it is empty.`;
  if (loss.code === 'missing-document') return t`“${title}” names no readable document file, so it is empty.`;
  if (loss.code === 'comments') return t`A linked comment or footnote in “${title}” could not be read; its anchor stays as text.`;
  if (loss.code === 'snapshot') return t`The snapshot “${title}” could not be read and stays out.`;
  if (loss.code === 'snapshot-index') return t`The RTF text of the snapshot “${title}” is missing or unreadable; its plain index text is used instead.`;
  if (loss.code === 'formatting') return t`Some highlighting, colours and screenplay layout in “${title}” stay out.`;
  return loss.value ?? loss.code;
}


function dedupeLosses(losses: readonly { readonly message: string; readonly count?: number }[]): readonly { readonly message: string; readonly count?: number }[] {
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

const flattenScrivener = (nodes: readonly ScrivenerNode[]): ScrivenerNode[] => nodes.flatMap((node) => [node, ...flattenScrivener(node.children)]);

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
function codexCandidates(read: ScrivenerImport | null): CodexCandidate[] {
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

function candidateAction(candidate: CodexCandidate, settings: PreviewSettings): 'character' | 'place' | 'item' | 'research' | 'skip' {
  const value = settings.chips[codexChipId(candidate.node.id)] ?? candidate.kind;
  return value === 'character' || value === 'place' || value === 'item' || value === 'research' || value === 'skip' ? value : candidate.kind;
}

/** Remove a candidate folder from the ordinary tree when the writer maps it to codex or skips it. */
function withoutMappedCodexFolders(nodes: readonly ScrivenerNode[], candidates: readonly CodexCandidate[], settings: PreviewSettings): ScrivenerNode[] {
  const byId = new Map(candidates.map((candidate) => [candidate.node.id, candidate]));
  const filter = (node: ScrivenerNode): ScrivenerNode | undefined => {
    const candidate = byId.get(node.id);
    if (candidate !== undefined && candidateAction(candidate, settings) !== 'research') return undefined;
    return { ...node, children: node.children.flatMap((child) => {
      const kept = filter(child);
      return kept === undefined ? [] : [kept];
    }) };
  };
  return nodes.flatMap((node) => {
    const kept = filter(node);
    return kept === undefined ? [] : [kept];
  });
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

function dateAnchor(nodes: readonly ScrivenerNode[]): number | undefined {
  const dates = flattenScrivener(nodes).flatMap((node) => node.customMetadata.flatMap((field) => {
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

const countPreviewDocuments = (nodes: readonly PreviewNode[]): number => nodes.reduce((sum, node) => sum + (node.role === 'part' || node.role === 'chapter' ? 0 : 1) + countPreviewDocuments(node.children ?? []), 0);

function firstPictureRef(node: ScrivenerNode): string | undefined {
  const own = /!\[[^\]]*\]\((import:[^)\s]+)/.exec(node.body ?? '')?.[1];
  if (own !== undefined) return own;
  for (const child of node.children) {
    const found = firstPictureRef(child);
    if (found !== undefined) return found;
  }
  return undefined;
}


function snapshotTotals(nodes: readonly ScrivenerNode[]): { count: number; words: number } {
  let count = 0;
  let words = 0;
  for (const node of flattenScrivener(nodes)) {
    count += node.snapshots.length;
    words += node.snapshots.reduce((sum, snapshot) => sum + snapshot.words, 0);
  }
  return { count, words };
}

function snapshotCap(settings: PreviewSettings): number | undefined {
  const value = Number.parseInt(settings.chips[SNAPSHOT_CAP_CHIP] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function includedSnapshotKeys(read: ScrivenerImport, settings: PreviewSettings): ReadonlySet<string> {
  const keys = new Set<string>();
  if (settings.options[SNAPSHOTS_OPTION] === false) return keys;
  const cap = snapshotCap(settings);
  const sources = [...read.manuscript, ...read.research, ...(settings.options[TRASH_OPTION] === true ? read.trashNodes : [])];
  for (const node of flattenScrivener(sources)) {
    for (const snapshot of cap === undefined ? node.snapshots : node.snapshots.slice(-cap)) keys.add(snapshot.scanKey);
  }
  return keys;
}


function snapshotLossIncluded(loss: ScrivenerLoss, settings: PreviewSettings, trashDocumentIds: ReadonlySet<string>): boolean {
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
function snapshotResearch(read: ScrivenerImport, settings: PreviewSettings, includeTrash: boolean): ScrivenerNode[] {
  if (settings.options[SNAPSHOTS_OPTION] === false) return [];
  const cap = snapshotCap(settings);
  const sources = [...read.manuscript, ...read.research, ...(includeTrash ? read.trashNodes : [])];
  const groups: ScrivenerNode[] = [];
  for (const node of flattenScrivener(sources)) {
    if (node.snapshots.length === 0) continue;
    const kept = cap === undefined ? node.snapshots : node.snapshots.slice(-cap);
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

const countSnapshotDocuments = (nodes: readonly PreviewNode[]): number => flattenPreview(nodes).filter((node) => node.id.startsWith('scrivener-scrivener-snapshot-')).length;
const flattenPreview = (nodes: readonly PreviewNode[]): PreviewNode[] => nodes.flatMap((node) => [node, ...flattenPreview(node.children ?? [])]);

function codexRowsFor(read: ScrivenerImport | null, settings: PreviewSettings): PreviewCodexRow[] {
  if (read === null) return [];
  const rows: PreviewCodexRow[] = [];
  for (const candidate of codexCandidates(read)) {
    const action = candidateAction(candidate, settings);
    if (action === 'research' || action === 'skip') continue;
    const items = flattenScrivener(candidate.node.children).filter((node) => node.type === 'text');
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

/** A Scrivener zip or folder in the preview, read in the Worker. */
export function scrivenerPreviewSource(fileName: string, openReq: ReaderOpen): ImportPreviewSource {
  const host = new ReaderHost();
  let current: ScrivenerImport | null = null;
  let projects: readonly string[] = [];
  let loadedProject: string | undefined;

  const projectPaths = async (): Promise<readonly string[]> => {
    if (openReq.reader === 'scrivener-folder') return openReq.files.filter((file) => /\.scrivx$/i.test(file.path)).map((file) => file.path);
    if (openReq.reader === 'scrivener-zip') {
      const opened = await openZip(openReq.bytes, SCRIVENER_ZIP_LIMITS, scrivenerMemberNeeded);
      return opened.ok ? opened.value.entries.filter((entry) => /\.scrivx$/i.test(entry.path)).map((entry) => entry.path) : [];
    }
    return [];
  };

  const readProject = async (projectPath: string | undefined, signal: AbortSignal): Promise<void> => {
    const reply = await host.read({ kind: 'read', reader: 'scrivener', ...(projectPath === undefined ? {} : { projectPath }) }, signal);
    if (reply.kind !== 'scrivener') throw new Error(t`It is not a Scrivener import.`);
    if (!reply.result.ok) throw new Error(scrivenerErrorText(reply.result.error));
    current = reply.result.value;
    loadedProject = projectPath;
  };

  const pictures = (): PreviewPicture[] => {
    const read = current;
    if (read === null) return [];
    return read.assets.flatMap((asset) => {
      const data = read.assetData.get(asset.ref);
      if (data === undefined) return [];
      return [{ ref: asset.ref, name: asset.name ?? asset.ref.slice('import:'.length), bytes: data.length, ...(asset.mime === undefined ? {} : {}), data: () => data }];
    });
  };

  const convert = (nodes: readonly ScrivenerNode[], blocks: PreviewBlock[], researchTop: boolean, withPictures: boolean, settings: PreviewSettings, anchor: number | undefined, sceneFields: boolean): Converted => {
    const media: PreviewNode[] = [];
    let scenes = 0;
    let chapters = 0;
    let parts = 0;
    let picturesCount = 0;
    const make = (node: ScrivenerNode, topResearch: boolean): PreviewNode | undefined => {
      if (node.type === 'media') {
        const start = blocks.length;
        const additions = metadataAdditions(node, settings, anchor, sceneFields);
        const allNotes = [node.notes ?? '', ...additions.notes].filter((part) => part !== '').join('\n\n');
        const allKeywords = [...new Set([...node.keywords, ...additions.keywords])];
        media.push({
          id: `scrivener-media-${node.id}`,
          role: 'back',
          title: node.title,
          startBlock: start,
          endBlock: start,
          words: wordsIn(`${node.synopsis ?? ''} ${allNotes}`),
          ...(node.synopsis === undefined ? {} : { synopsis: node.synopsis }),
          ...(allNotes === '' ? {} : { notes: allNotes }),
          ...(allKeywords.length === 0 ? {} : { keywords: allKeywords }),
          ...(node.status === undefined && node.label === undefined ? {} : { fields: { ...(node.status === undefined ? {} : { Status: node.status }), ...(node.label === undefined ? {} : { Label: node.label }) } }),
          place: 'research',
        });
        return undefined;
      }
      const start = blocks.length;
      const body = node.body !== undefined && !withPictures ? node.body.replace(/!\[([^\]]*)\]\(import:[^)]+\)/g, (_match, alt: string) => alt) : node.body;
      const additions = metadataAdditions(node, settings, anchor, sceneFields);
      const allNotes = [node.notes ?? '', ...additions.notes].filter((part) => part !== '').join('\n\n');
      const allKeywords = [...new Set([...node.keywords, ...additions.keywords])];
      if (body !== undefined) pushBodyBlocks(body, blocks);
      const children = (node.children ?? []).flatMap((child) => {
        const made = make(child, false);
        return made === undefined ? [] : [made];
      });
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
        ...(allNotes === '' ? {} : { notes: allNotes }),
        ...(node.synopsis === undefined ? {} : { synopsis: node.synopsis }),
        ...(allKeywords.length === 0 ? {} : { keywords: allKeywords }),
        ...(Object.keys(additions.sceneMeta).length === 0 ? {} : { sceneMeta: additions.sceneMeta }),
        ...(node.status === undefined && node.label === undefined ? {} : { fields: { ...(node.status === undefined ? {} : { Status: node.status }), ...(node.label === undefined ? {} : { Label: node.label }) } }),
        ...(node.includeInCompile ? {} : { excludeFromCompile: true }),
        ...(topResearch ? { place: 'research' as const } : {}),
      };
    };
    return { nodes: nodes.flatMap((node) => {
      const made = make(node, researchTop);
      return made === undefined ? [] : [made];
    }), media, scenes, chapters, parts, pictures: picturesCount };
  };

  const plan = (settings: PreviewSettings): PreviewPlan => {
    const blocks: PreviewBlock[] = [];
    const read = current;
    if (read === null) return { blocks, markers: [], tree: [], counts: { words: 0, parts: 0, chapters: 0, scenes: 0, images: 0, comments: 0, footnotes: 0 }, losses: [], flags: [] };
    const withPictures = settings.options[PICTURES_OPTION] !== false;
    const candidates = codexCandidates(read);
    const manuscriptNodes = withoutMappedCodexFolders(read.manuscript, candidates, settings);
    const researchNodes = withoutMappedCodexFolders(read.research, candidates, settings);
    const trashNodes = withoutMappedCodexFolders(read.trashNodes, candidates, settings);
    const anchor = settings.options[DATE_DAYS_OPTION] === true ? dateAnchor(manuscriptNodes) : undefined;
    const manuscript = convert(manuscriptNodes, blocks, false, withPictures, settings, anchor, true);
    const snapshots = snapshotResearch(read, settings, settings.options[TRASH_OPTION] === true);
    const research = convert([...researchNodes, ...snapshots], blocks, true, withPictures, settings, anchor, false);
    const trash = settings.options[TRASH_OPTION] === true ? convert(trashNodes, blocks, true, withPictures, settings, anchor, false) : { nodes: [], media: [], scenes: 0, chapters: 0, parts: 0, pictures: 0 };
    const media = [...manuscript.media, ...research.media, ...trash.media];
    const tree = [...manuscript.nodes, ...research.nodes, ...trash.nodes, ...(settings.options[MEDIA_STUBS_OPTION] === false ? [] : media)];
    const comments = tree.reduce((sum, node) => sum + ((node.notes?.match(/\n\n/g)?.length ?? 0) + (node.notes === undefined || node.notes === '' ? 0 : 1)), 0);
    const footnotes = blocks.reduce((sum, block) => sum + (block.text.match(/^\[\^[^\]]+]:/gm)?.length ?? 0), 0);
    const trashDocumentIds = new Set(flattenScrivener(read.trashNodes).map((node) => node.id));
    return {
      blocks,
      markers: [],
      tree,
      counts: {
        words: blocks.reduce((sum, block) => sum + wordsIn(block.text), 0),
        parts: manuscript.parts + research.parts + trash.parts,
        chapters: manuscript.chapters + research.chapters + trash.chapters,
        scenes: manuscript.scenes + research.scenes + trash.scenes,
        images: manuscript.pictures + research.pictures + trash.pictures,
        comments,
        footnotes,
      },
      ...(read.targets?.draftWords === undefined ? {} : { goals: [{ target: read.targets.draftWords, ...(read.targets.deadline === undefined ? {} : { deadline: read.targets.deadline }) }] }),
      losses: dedupeLosses(read.losses.filter((loss) => snapshotLossIncluded(loss, settings, trashDocumentIds)).map((loss) => ({ message: scrivenerLossText(loss), ...(loss.count === undefined ? {} : { count: loss.count }) }))),
      flags: [],
    };
  };

  return {
    fileName,
    readOnly: true,
    title: t`Import “${{ file: fileName }}”`,
    intro: t`Scrivener structure comes from its binder. Trash stays out unless you choose it below; PDFs and media are named in the losses.`,
    load: async (progress, signal) => {
      progress(t`Reading ${{ file: fileName }}…`);
      await host.open(openReq, signal);
      projects = await projectPaths();
      await readProject(projects.length > 1 ? projects[0] : undefined, signal);
    },
    prepare: async (settings, signal) => {
      if (projects.length < 2) return;
      const chosen = settings.chips[PROJECT_CHIP];
      if (chosen !== loadedProject) await readProject(chosen, signal);
    },
    prepared: (settings) => projects.length < 2 || settings.chips[PROJECT_CHIP] === loadedProject,
    dispose: () => host.dispose(),
    chips: (): readonly PreviewChip[] => [
      ...(projects.length < 2 ? [] : [{
        id: PROJECT_CHIP,
        label: t`Project`,
        value: loadedProject ?? '',
        options: projects.map((path) => ({ value: path, label: path.replace(/\.scrivx$/i, '') })),
      }]),
      ...(current !== null && snapshotTotals([...current.manuscript, ...current.research, ...current.trashNodes]).count === 0 ? [] : [{
        id: SNAPSHOT_CAP_CHIP,
        label: t`Snapshots per document`,
        value: 'all',
        options: [
          { value: 'all', label: t`All` },
          { value: '1', label: t`Newest 1` },
          { value: '2', label: t`Newest 2` },
          { value: '3', label: t`Newest 3` },
          { value: '5', label: t`Newest 5` },
          { value: '10', label: t`Newest 10` },
        ],
      }]),
      ...codexCandidates(current).map((candidate) => {
        const title = candidate.node.title;
        return {
          id: codexChipId(candidate.node.id),
          label: t`“${title}” folder`,
          value: candidate.kind,
          options: [
            { value: 'character', label: t`Codex characters` },
            { value: 'place', label: t`Codex places` },
            { value: 'item', label: t`Codex items` },
            { value: 'research', label: t`Research` },
            { value: 'skip', label: t`Skip` },
          ],
        };
      }),
    ],
    options: (): PreviewOption[] => {
      const read = current;
      if (read === null) return [];
      const mediaCount = plan({ chips: {}, options: { [TRASH_OPTION]: true, [MEDIA_STUBS_OPTION]: true } }).tree.filter((node) => node.id.startsWith('scrivener-media-')).length;
      const shown = pictures();
      const megabytes = shown.reduce((sum, picture) => sum + picture.bytes, 0) / 1_000_000;
      const trashCount = read.trash;
      const pictureCount = shown.length;
      const collectionCount = read.collections.length;
      const dateCount = flattenScrivener(read.manuscript).filter((node) => node.type === 'text').reduce((sum, node) => sum + node.customMetadata.filter((field) => field.type === 'Date').length, 0);
      const snapshots = snapshotTotals([...read.manuscript, ...read.research, ...read.trashNodes]);
      const snapshotOptionCount = snapshots.count;
      const snapshotOptionWords = formatCount(snapshots.words);
      return [
        ...(snapshots.count === 0 ? [] : [{ id: SNAPSHOTS_OPTION, label: plural(snapshotOptionCount, { one: 'Import # snapshot', other: 'Import # snapshots' }), checked: true, detail: t`${snapshotOptionWords} words.` }]),
        ...(trashCount === 0 ? [] : [{ id: TRASH_OPTION, label: plural(trashCount, { one: 'Import Trash (# document)', other: 'Import Trash (# documents)' }), checked: false }]),
        ...(collectionCount === 0 ? [] : [{ id: COLLECTIONS_OPTION, label: plural(collectionCount, { one: 'Import # collection as keywords', other: 'Import # collections as keywords' }), checked: true }]),
        ...(dateCount === 0 ? [] : [{ id: DATE_DAYS_OPTION, label: plural(dateCount, { one: 'Derive story days from # date field', other: 'Derive story days from # date fields' }), checked: false }]),
        ...(mediaCount === 0 ? [] : [{ id: MEDIA_STUBS_OPTION, label: plural(mediaCount, { one: 'Keep a Research stub for # media file', other: 'Keep Research stubs for # media files' }), checked: true }]),
        ...(pictureCount === 0 ? [] : [{ id: PICTURES_OPTION, label: plural(pictureCount, { one: 'Import # picture', other: 'Import # pictures' }), checked: true, detail: t`About ${{ size: formatCount(Math.max(0.1, Math.round(megabytes * 10) / 10)) }} MB.` }]),
      ];
    },
    plan,
    fields: () => {
      const rows: ScrivenerNode[] = [];
      const walk = (nodes: readonly ScrivenerNode[]): void => {
        for (const node of nodes) {
          rows.push(node);
          walk(node.children);
        }
      };
      walk(current?.manuscript ?? []);
      walk(current?.research ?? []);
      walk(current?.trashNodes ?? []);
      const statuses = rows.flatMap((node) => node.status === undefined ? [] : [node.status]);
      const labels = rows.flatMap((node) => node.label === undefined ? [] : [node.label]);
      return [
        ...(statuses.length === 0 ? [] : [{ key: 'Status', count: statuses.length, samples: [...new Set(statuses)], suggested: 'status' as const }]),
        ...(labels.length === 0 ? [] : [{ key: 'Label', count: labels.length, samples: [...new Set(labels)], suggested: 'label' as const }]),
      ];
    },
    codexRows: (settings) => codexRowsFor(current, settings ?? { chips: {}, options: {} }),
    pictures,
    picturesOption: PICTURES_OPTION,
    metadata: () => ({ title: current?.title ?? '' }),
    scanExtra: (settings): ScanExtra[] => {
      const read = current;
      if (read === null) return [];
      const titles: string[] = [];
      const synopses: ScanExtra[] = [];
      const walk = (nodes: readonly ScrivenerNode[]): void => {
        for (const node of nodes) {
          titles.push(node.title);
          if (node.synopsis !== undefined) synopses.push({ label: t`Synopsis of “${{ title: node.title }}”`, text: node.synopsis });
          walk(node.children);
        }
      };
      const custom: ScanExtra[] = [];
      const customWalk = (nodes: readonly ScrivenerNode[]): void => {
        for (const node of nodes) {
          if (node.customMetadata.length > 0) custom.push({ label: t`Custom metadata of “${{ title: node.title }}”`, text: node.customMetadata.map((field) => `${field.title}: ${field.value}`).join('\n') });
          if (node.references.length > 0) custom.push({ label: t`References of “${{ title: node.title }}”`, text: node.references.map((reference) => `${reference.title} ${reference.destination ?? reference.binderId ?? ''}`).join('\n') });
          customWalk(node.children);
        }
      };
      walk(read.manuscript);
      walk(read.research);
      customWalk(read.manuscript);
      customWalk(read.research);
      if (settings.options[TRASH_OPTION] === true) {
        walk(read.trashNodes);
        customWalk(read.trashNodes);
      }
      const collectionNames = [...new Set(read.collections.map((collection) => collection.title))];
      const snapshotTitles: string[] = [];
      const snapshotScanKeys = includedSnapshotKeys(read, settings);
      if (settings.options[SNAPSHOTS_OPTION] !== false) {
        const cap = snapshotCap(settings);
        const snapshotSources = [...read.manuscript, ...read.research, ...(settings.options[TRASH_OPTION] === true ? read.trashNodes : [])];
        for (const node of flattenScrivener(snapshotSources)) {
          for (const snapshot of cap === undefined ? node.snapshots : node.snapshots.slice(-cap)) snapshotTitles.push(`${snapshot.title} — ${snapshot.date}`);
        }
      }
      const importedScanExtras = read.scanExtra.filter((part) => part.snapshotKey === undefined || snapshotScanKeys.has(part.snapshotKey));
      return [
        ...custom,
        ...(collectionNames.length === 0 ? [] : [{ label: t`Scrivener collections`, text: collectionNames.join('\n') }]),
        ...(titles.length === 0 ? [] : [{ label: t`Titles`, text: titles.join('\n') }]),
        ...(snapshotTitles.length === 0 ? [] : [{ label: t`Snapshot titles`, text: snapshotTitles.join('\n') }]),
        ...synopses,
        ...importedScanExtras.map((part) => ({ label: part.where, text: part.text })),
      ];
    },
    termColors: () => {
      const read = current;
      if (read === null) return {};
      const labels = colorMap(read.labels);
      const statuses = colorMap(read.statuses);
      return { ...(Object.keys(statuses).length === 0 ? {} : { statuses }), ...(Object.keys(labels).length === 0 ? {} : { labels }) };
    },
    report: (preview) => {
      const read = current;
      if (read === null) return [];
      const lines: string[] = [];
      const count = preview.counts.scenes;
      if (count > 0) lines.push(plural(count, { one: '# Scrivener text document', other: '# Scrivener text documents' }));
      const snapshotTotal = snapshotTotals([...read.manuscript, ...read.research, ...read.trashNodes]);
      const snapshotIncluded = countSnapshotDocuments(preview.tree);
      const snapshotWords = flattenPreview(preview.tree).filter((node) => node.id.startsWith('scrivener-scrivener-snapshot-')).reduce((sum, node) => sum + node.words, 0);
      if (snapshotIncluded > 0) lines.push(plural(snapshotIncluded, { one: '# Scrivener snapshot becomes a Research document', other: '# Scrivener snapshots become Research documents' }));
      const snapshotWordText = formatCount(snapshotWords);
      if (snapshotIncluded > 0) lines.push(t`Snapshot text carries ${snapshotWordText} words.`);
      const snapshotSkipped = snapshotTotal.count - snapshotIncluded;
      if (snapshotSkipped > 0) lines.push(plural(snapshotSkipped, { one: '# snapshot stays out by the preview choice', other: '# snapshots stay out by the preview choice' }));
      if (read.templateSheets > 0) { const templateCount = read.templateSheets; lines.push(plural(templateCount, { one: '# Template Sheet stays out', other: '# Template Sheets stay out' })); }
      if (read.trash > 0) { const trashCount = read.trash; lines.push(plural(trashCount, { one: '# Trash document stays out unless the option is chosen', other: '# Trash documents stay out unless the option is chosen' })); }
      if (read.collections.length > 0) { const collectionCount = read.collections.length; lines.push(plural(collectionCount, { one: '# collection becomes collection keywords when the option is on', other: '# collections become collection keywords when the option is on' })); }
      if (read.savedSearches > 0) { const searchCount = read.savedSearches; lines.push(plural(searchCount, { one: '# saved search stays out; its query is not in the project file', other: '# saved searches stay out; their queries are not in the project file' })); }
      if (read.targets?.draftWords !== undefined) lines.push(read.targets.deadline === undefined ? t`The project word target becomes a manuscript goal.` : t`The project word target becomes a manuscript goal with its deadline.`);
      if (read.targets?.sessionWords !== undefined) lines.push(t`The Scrivener session target stays out; Caotang's daily target is an app setting.`);
      if (read.documentTargets > 0) { const targetCount = read.documentTargets; lines.push(plural(targetCount, { one: '# document word target stays out in this version', other: '# document word targets stay out in this version' })); }
      if (read.placeholders > 0) { const placeholderCount = read.placeholders; lines.push(plural(placeholderCount, { one: '# Scrivener placeholder is kept as text', other: '# Scrivener placeholders are kept as text' })); }
      if (read.writingHistory) lines.push(t`Scrivener writing history stays out; Caotang keeps its own session history after the import.`);
      return [{ heading: t`Scrivener`, label: t`What the project carried`, lines }];
    },
    importLabel: (preview, settings) => {
      const rows = settings === undefined || current === null ? [] : codexRowsFor(current, settings);
      const count = countPreviewDocuments(preview.tree) + rows.filter((row) => row.page !== undefined).length;
      return count === 0 ? t`Import` : plural(count, { one: 'Import # document', other: 'Import # documents' });
    },
  };
}

/** A zipped `.scriv` project. */
export function scrivenerZipPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return scrivenerPreviewSource(fileName, { kind: 'open', reader: 'scrivener-zip', bytes });
}

/** A `.scriv` folder picked in Chromium or listed by a folder input. */
export function scrivenerFolderPreviewSource(fileName: string, files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[]): ImportPreviewSource {
  return scrivenerPreviewSource(fileName, { kind: 'open', reader: 'scrivener-folder', files });
}
