/**
 * What the reader-backed preview sources share: a Worker read cached by the settings it depends on, the pictures and their option
 * drawn from a read document, the encoding chip and its guess note (plain text, captions, tables), and the report lines several
 * readers word the same way.
 */
/* lingui-set comment="Shared wording of the reader-backed imports. Interpolated values: file (the file's name), size (megabytes); the plural counts are pictures or dropped parts of the file." */

import { plural, t } from '@lingui/core/macro';
import type { ImportDocument } from '@caotang/import-core';
import { encodingName, type DecodableEncoding } from '@caotang/store/encoding';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewBlock, PreviewChip, PreviewCounts, PreviewMarker, PreviewNode, PreviewOption, PreviewPicture, PreviewPlan, PreviewReportList, PreviewSettings } from './model.js';
import { ReaderHost } from './reader-host.js';
import type { ReaderOpen, ReaderResult } from './reader-protocol.js';

export const NO_SETTINGS: PreviewSettings = { chips: {}, options: {} };
export const EMPTY_COUNTS: PreviewCounts = { words: 0, parts: 0, chapters: 0, scenes: 0, images: 0, comments: 0, footnotes: 0 };

/** A plan with nothing in it, before the file is read or when nothing can be imported. */
export function emptyPlan(extra: Partial<PreviewPlan> = {}): PreviewPlan {
  return { blocks: [], markers: [], tree: [], counts: EMPTY_COUNTS, losses: [], flags: [], ...extra };
}

export const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;

/** A body's non-empty lines as blocks: a `#` line is a heading without its marks, any other line a paragraph. */
export function lineBlocks(body: string, blocks: PreviewBlock[]): void {
  for (const line of body.split('\n')) {
    if (line.trim() === '') continue;
    blocks.push(line.startsWith('#') ? { kind: 'heading', text: line.replace(/^#+\s*/, '') } : { kind: 'para', text: line });
  }
}

/** The Ink knot heading the Inklewriter and Twee planners write for each section or passage. */
const KNOT = /^={2,}\s*(.+?)\s*={2,}\s*$/;

/** An Ink body's lines as blocks: a knot heading is a heading and a scene marker, any other line a paragraph. Returns the paragraphs' words. */
export function inkBlocks(body: string, reason: (knot: string) => string, blocks: PreviewBlock[], markers: PreviewMarker[]): number {
  let words = 0;
  for (const line of body.split('\n')) {
    if (line.trim() === '') continue;
    const knot = KNOT.exec(line);
    if (knot !== null) {
      markers.push({ blockIndex: blocks.length, kind: 'scene', reason: reason(knot[1] ?? '') });
      blocks.push({ kind: 'heading', text: knot[1] ?? line });
    } else {
      blocks.push({ kind: 'para', text: line });
      words += wordsIn(line);
    }
  }
  return words;
}

type ResultOf<K extends ReaderResult['kind']> = Extract<ReaderResult, { kind: K }> extends { readonly result: infer R } ? R : never;
type Ok<K extends ReaderResult['kind']> = Extract<ResultOf<K>, { readonly ok: true }>;
type Failed<K extends ReaderResult['kind']> = Extract<ResultOf<K>, { readonly ok: false }>;

/** A Worker reply's value, or the reader's refusal in the source's own words. */
export function replyValue<K extends ReaderResult['kind']>(
  reply: ReaderResult,
  kind: K,
  wrongKind: string,
  errorText: (error: Failed<K> extends { readonly error: infer E } ? E : never) => string,
): Ok<K> extends { readonly value: infer V } ? V : never {
  if (reply.kind !== kind) throw new Error(wrongKind);
  const { result } = reply as { readonly result: { readonly ok: boolean; readonly value?: unknown; readonly error?: unknown } };
  if (!result.ok) throw new Error(errorText(result.error as Parameters<typeof errorText>[0]));
  return result.value as Ok<K> extends { readonly value: infer V } ? V : never;
}

export interface ReaderCache<T> {
  readonly host: ReaderHost;
  /** The read the preview shows last. */
  readonly current: () => T | null;
  /** The settings of the last read asked for. */
  readonly settings: () => PreviewSettings;
  /** The read for these settings, or the last one while it is being read. */
  readonly readFor: (settings: PreviewSettings) => T | null;
  readonly key: (settings: PreviewSettings) => string;
  /** The source's life cycle: the first read with its progress line, a re-read per key, and the Worker's release. */
  readonly lifecycle: Required<Pick<ImportPreviewSource, 'load' | 'prepare' | 'prepared' | 'dispose'>>;
}

/**
 * A Worker read cached per key of the settings it depends on: the file is opened once, and a setting that changes the read (an
 * encoding, the tracked changes) reads the cached input again only the first time.
 */
export function readerCache<T>(input: {
  readonly fileName: string;
  readonly open: ReaderOpen;
  readonly read: (host: ReaderHost, settings: PreviewSettings, signal: AbortSignal) => Promise<T>;
  readonly key?: (settings: PreviewSettings) => string;
  /** A host already opened on the input (a TextBundle opened to look inside it first). */
  readonly opened?: ReaderHost;
}): ReaderCache<T> {
  const host = input.opened ?? new ReaderHost();
  const key = input.key ?? (() => '');
  const reads = new Map<string, T>();
  let current: T | null = null;
  let last = NO_SETTINGS;

  const prepare = async (settings: PreviewSettings, signal: AbortSignal): Promise<void> => {
    last = settings;
    const held = reads.get(key(settings)) ?? (await input.read(host, settings, signal));
    reads.set(key(settings), held);
    current = held;
  };

  return {
    host,
    current: () => current,
    settings: () => last,
    readFor: (settings) => reads.get(key(settings)) ?? current,
    key,
    lifecycle: {
      load: async (progress, signal) => {
        progress(t`Reading ${{ file: input.fileName }}…`);
        if (input.opened === undefined) await host.open(input.open, signal);
        await prepare(NO_SETTINGS, signal);
      },
      prepare,
      prepared: (settings) => reads.has(key(settings)),
      dispose: () => host.dispose(),
    },
  };
}

/** A reader's document with the picture bytes it carries. */
export interface DocumentRead {
  readonly document: ImportDocument;
  readonly assetData: ReadonlyMap<string, Uint8Array>;
}

/** The pictures a read document carries, each with its alt text; `nameOf` names a picture its asset does not name. */
export function documentPictures(read: DocumentRead | null, nameOf: (ref: string) => string = (ref) => ref): PreviewPicture[] {
  if (read === null) return [];
  const alts = new Map<string, string>();
  for (const block of read.document.blocks) if (block.kind === 'image' && block.alt.trim() !== '') alts.set(block.assetRef, block.alt);
  return (read.document.assets ?? []).flatMap((asset) => {
    const data = read.assetData.get(asset.ref);
    if (data === undefined) return [];
    const alt = alts.get(asset.ref);
    return [{ ref: asset.ref, name: asset.name ?? nameOf(asset.ref), bytes: data.length, ...(alt === undefined ? {} : { alt }), data: () => data }];
  });
}

/** The source unit (a book's file, a note) a node's first block came from. */
export function sourceUnitAt(document: ImportDocument, node: { readonly startBlock: number }): string | undefined {
  const block = document.blocks[node.startBlock];
  return block !== undefined && 'src' in block ? block.src?.sourceUnit : undefined;
}

/** A scene's front matter, as the Markdown-based readers give it. */
export interface FrontMatter {
  readonly scene: {
    readonly status?: string;
    readonly label?: string;
    readonly pov?: string;
    readonly dayOffset?: number;
    readonly storyPart?: NonNullable<PreviewNode['sceneMeta']>['storyPart'];
    readonly synopsis?: string;
    readonly keywords?: readonly string[];
  };
  readonly notes: string;
}

/** A node with its scene's front matter: the synopsis, keywords and notes added, the status, label and scene facts set. */
export function withFrontMatter(node: PreviewNode, { scene, notes }: FrontMatter): PreviewNode {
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

/**
 * Each leaf scene's front matter, attached once per file its first block came from. With `perLevel` (an Obsidian vault) the once is
 * counted per sibling level, so each level's first scene of a file carries its facts.
 */
export function attachFrontMatter(
  tree: readonly PreviewNode[],
  read: { readonly document: ImportDocument; readonly frontMatter: Readonly<Record<string, FrontMatter>> },
  perLevel = false,
): readonly PreviewNode[] {
  const attach = (nodes: readonly PreviewNode[]): readonly PreviewNode[] => {
    const attached = new Set<string>();
    const factsFor = (node: PreviewNode): PreviewNode => {
      const unit = sourceUnitAt(read.document, node);
      const leafScene = node.children === undefined && (node.role === 'scene' || node.role === 'text');
      const facts = unit === undefined || !leafScene || attached.has(unit) ? undefined : read.frontMatter[unit];
      const children = node.children === undefined ? undefined : perLevel ? attach(node.children) : node.children.map(factsFor);
      if (facts === undefined) return children === undefined ? node : { ...node, children };
      if (unit !== undefined) attached.add(unit);
      const withFacts = withFrontMatter(node, facts);
      return children === undefined ? withFacts : { ...withFacts, children };
    };
    return nodes.map(factsFor);
  };
  return attach(tree);
}

/** The splitter's document hooks over a cached read: its life cycle, its document per settings and its pictures. */
export function documentParts<T extends DocumentRead>(cache: ReaderCache<T>, picturesOption: string, nameOf?: (ref: string) => string) {
  return {
    ...cache.lifecycle,
    read: (settings: PreviewSettings) => ({ doc: cache.readFor(settings)?.document ?? { blocks: [] } }),
    readKey: cache.key,
    picturesOption,
    pictures: () => documentPictures(cache.current(), nameOf),
  };
}

/** The option that brings the pictures in, with their size; none when there is no picture. */
export function picturesOption(id: string, pictures: readonly PreviewPicture[], checked = true): PreviewOption[] {
  const count = pictures.length;
  if (count === 0) return [];
  const megabytes = pictures.reduce((sum, picture) => sum + picture.bytes, 0) / 1_000_000;
  return [{ id, label: plural(count, { one: 'Import # picture', other: 'Import # pictures' }), checked, detail: t`About ${{ size: formatCount(Math.max(0.1, Math.round(megabytes * 10) / 10)) }} MB.` }];
}

/** A report list, or none when it has no line. */
export function reportList(heading: string, label: string, lines: readonly string[]): PreviewReportList[] {
  return lines.length === 0 ? [] : [{ heading, label, lines }];
}

/** The pictures a file only links to on the internet; the import never downloads them. */
export function remotePicturesList(remote: number): PreviewReportList[] {
  return remote === 0
    ? []
    : [{ heading: t`Remote pictures`, label: t`What was not downloaded`, lines: [plural(remote, { one: '# picture on the internet was not downloaded', other: '# pictures on the internet were not downloaded' })] }];
}

/** The report's line for each part of a file a reader drops; each parameter's name is the catalogue's placeholder. */
const DROPPED_LINES = {
  scripts: (scripts: number) => plural(scripts, { one: '# script was removed', other: '# scripts were removed' }),
  styles: (styles: number) => plural(styles, { one: '# stylesheet was removed', other: '# stylesheets were removed' }),
  iframes: (iframes: number) => plural(iframes, { one: '# iframe was removed', other: '# iframes were removed' }),
  media: (media: number) => plural(media, { one: '# audio or video player was removed', other: '# audio or video players were removed' }),
  eventAttrs: (eventAttrs: number) => plural(eventAttrs, { one: '# event handler was removed', other: '# event handlers were removed' }),
  unsafeLinks: (unsafeLinks: number) => plural(unsafeLinks, { one: '# unsafe link kept its text only', other: '# unsafe links kept their text only' }),
  svg: (svg: number) => plural(svg, { one: '# SVG picture was refused, because it can carry script', other: '# SVG pictures were refused, because they can carry script' }),
  underline: (underline: number) => plural(underline, { one: '# underlined run was read as italics', other: '# underlined runs were read as italics' }),
  fonts: (fonts: number) => plural(fonts, { one: '# font choice was not kept', other: '# font choices were not kept' }),
  textBoxes: (textBoxes: number) => plural(textBoxes, { one: '# text box was read as a paragraph', other: '# text boxes were read as paragraphs' }),
} as const;

export type DroppedKind = keyof typeof DROPPED_LINES;

/** One line per dropped kind the reader counted, in the order asked for. */
export function droppedLines(dropped: Partial<Record<DroppedKind, number>>, kinds: readonly DroppedKind[]): string[] {
  return kinds.flatMap((kind) => {
    const count = dropped[kind] ?? 0;
    return count > 0 ? [DROPPED_LINES[kind](count)] : [];
  });
}

// ---------------------------------------------------------------------------------------------------------------------------
// The encoding chip and its guess note (plain text, captions, tables)
// ---------------------------------------------------------------------------------------------------------------------------

/** An encoding's name as the chip shows it. */
export function encodingLabel(encoding: DecodableEncoding): string {
  return encoding === 'utf-8' ? 'UTF-8' : encodingName(encoding);
}

const ENCODINGS: readonly DecodableEncoding[] = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'iso-8859-15', 'gb18030', 'big5', 'shift_jis', 'euc-kr'];

/** Whether a chip's value names an encoding the readers decode (the text, captions and table imports' encoding chip). */
export function isEncoding(value: string | undefined): value is DecodableEncoding {
  return value !== undefined && (ENCODINGS as readonly string[]).includes(value);
}

/** The encoding chip over the first read's choices; none when the encoding was not a guess. */
export function encodingChip(id: string, first: { readonly suggested: DecodableEncoding; readonly choices: readonly DecodableEncoding[] } | null, value: string | undefined = first?.suggested): PreviewChip[] {
  return first === null || first.choices.length === 0 ? [] : [{ id, label: t`Encoding`, value: value ?? first.suggested, options: first.choices.map((encoding) => ({ value: encoding, label: encodingLabel(encoding) })) }];
}

/** The report's note that the encoding is a guess the writer can change. */
export function encodingGuessReport(encoding: DecodableEncoding): PreviewReportList {
  const label = t`Encoding`;
  return { heading: label, label, lines: [t`The file is read as ${{ encoding: encodingLabel(encoding) }}, a guess. If letters look wrong in the text, choose another encoding.`] };
}
