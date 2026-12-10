/**
 * The project's member files: reading one from the archive as bytes, text, XML or an RTF document, the caps on what is kept, and
 * the collector the documents' losses, scan text and pictures go into.
 */

import type { ImportAsset } from '@caotang/import-core';
import { childElements, readXml, textOf, type XmlElement } from '@caotang/import-read/xml';
import type { ImportArchive } from '@caotang/import-read/zip';
import { readRtf, type RtfLink } from '@caotang/import-rtf';
import { attrOf } from './binder.js';
import { commentsOf, markdownOf } from './markers.js';
import type { ScrivenerLoss } from './types.js';

export const SYNOPSIS_CHARS = 2_000;
export const NOTE_CHARS = 50_000;
export const BODY_CHARS = 1_000_000;

export const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;
export const cap = (text: string, max: number): { text: string; truncated: boolean } => (text.length <= max ? { text, truncated: false } : { text: text.slice(0, max), truncated: true });

/** A member's bytes, or undefined when it is absent or cannot be read. */
export async function readEntry(archive: ImportArchive, path: string): Promise<Uint8Array | undefined> {
  if (archive.entry(path) === undefined) return undefined;
  const read = await archive.read(path);
  return read.ok ? read.value : undefined;
}

export async function readUtf8(archive: ImportArchive, path: string): Promise<string | undefined> {
  const bytes = await readEntry(archive, path);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
}

/** A member's XML root, or undefined when it is absent, unreadable or not XML. */
export async function readXmlRoot(archive: ImportArchive, path: string): Promise<XmlElement | undefined> {
  const bytes = await readEntry(archive, path);
  if (bytes === undefined) return undefined;
  const xml = readXml(bytes);
  return xml.ok ? xml.document.root : undefined;
}

export interface RtfRead {
  readonly markdown: string;
  readonly comments: string;
  readonly losses: readonly ScrivenerLoss[];
  readonly scan: readonly { where: string; text: string }[];
  readonly links: readonly RtfLink[];
  readonly blockTexts: readonly string[];
  readonly placeholders: number;
  readonly assets: readonly ImportAsset[];
  readonly assetData: ReadonlyMap<string, Uint8Array>;
}

/** Scrivener `<$…>` placeholders other than its own `<$Scr_…>` style markers. */
export const placeholdersIn = (markdown: string): number => (markdown.match(/<\$(?!Scr_)[A-Za-z][^>]*>/g) ?? []).length;

export async function readRtfFile(archive: ImportArchive, path: string, assetPrefix: string): Promise<RtfRead | undefined> {
  const bytes = await readEntry(archive, path);
  if (bytes === undefined) return undefined;
  const parsed = readRtf(bytes, { assetPrefix });
  if (!parsed.ok) return undefined;
  const { document } = parsed.value;
  const markdown = markdownOf(document);
  const losses: ScrivenerLoss[] = markdown.length > BODY_CHARS ? [{ code: 'truncated', subject: 'body' }] : [];
  if ((document.losses ?? []).length > 0) losses.push({ code: 'formatting', count: document.losses?.length });
  return { markdown: cap(markdown, BODY_CHARS).text, placeholders: placeholdersIn(markdown), comments: commentsOf(document), losses, scan: parsed.value.scanExtra.map((extra) => ({ where: extra.where, text: extra.text })), links: parsed.value.links, blockTexts: document.blocks.map((block) => ('text' in block ? block.text : '')), assets: document.assets ?? [], assetData: parsed.value.assetData };
}

/** What every document read adds to the import: losses, text for the injection scan, pictures and placeholders. */
export class Collected {
  readonly losses: ScrivenerLoss[] = [];
  readonly scanExtra: { where: string; text: string; snapshotKey?: string }[] = [];
  readonly assets: ImportAsset[] = [];
  readonly assetData = new Map<string, Uint8Array>();
  placeholders = 0;
  snapshotSequence = 0;

  /** A document's losses (each passed through `loss`), its scan text under `where`, and its pictures. */
  absorb(read: RtfRead, loss: (loss: ScrivenerLoss) => ScrivenerLoss, where: string, snapshotKey?: string): void {
    this.losses.push(...read.losses.map(loss));
    this.scanExtra.push(...read.scan.map((extra) => ({ where: `${where}${extra.where}`, text: extra.text, ...(snapshotKey === undefined ? {} : { snapshotKey }) })));
    this.assets.push(...read.assets);
    for (const [ref, bytes] of read.assetData) this.assetData.set(ref, bytes);
  }
}

/** A comment Scrivener links from the text (`scrivcmt://ID`), from the document's `content.comments`. */
export interface LinkedScrivenerComment {
  readonly id: string;
  readonly footnote: boolean;
  readonly md: string;
}

export async function readLinkedComments(archive: ImportArchive, path: string): Promise<LinkedScrivenerComment[]> {
  const root = await readXmlRoot(archive, path);
  if (root === undefined) return [];
  const out: LinkedScrivenerComment[] = [];
  for (const element of childElements(root, 'Comment')) {
    const id = attrOf(element, 'ID') ?? '';
    const rtf = textOf(element).trim();
    if (id === '' || rtf === '') continue;
    const parsed = readRtf(new TextEncoder().encode(rtf), { assetPrefix: 'import:scrivener-comment-' });
    if (!parsed.ok) continue;
    out.push({ id, footnote: (attrOf(element, 'Footnote') ?? '').toLowerCase() === 'yes', md: markdownOf(parsed.value.document).trim() });
  }
  return out;
}
