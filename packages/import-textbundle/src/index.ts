/**
 * @caotang/import-textbundle: the TextBundle and TextPack reader (#282, epic #263).
 *
 * TextBundle (a `.textbundle` folder) and TextPack (its zip) are the open interchange of the Apple writing apps: Markdown plus
 * `assets/` plus `info.json`. This is a thin layer over the Markdown reader (#280): it finds the bundle's text and info, names the
 * app, applies that app's comments, tags and Content Blocks, and hands the body to the Markdown reader. No DOM, no third-party
 * dependencies: it runs on the main thread, in a `'self'` Worker and in Node.
 */

import type { ImportBlock, ImportDocument } from '@caotang/import-core';
import { dropUnresolvedPictures, pictureRefusal, type PictureRefusal } from '@caotang/import-html';
import { naturalCompare, readMarkdownFile, type MarkdownFileFacts } from '@caotang/import-markdown';
import type { ImportArchive } from '@caotang/import-read/zip';
import { decodePlainText } from '@caotang/import-read/text';
import { contentBlockRefs, expandContentBlocks, iaAuthorship } from './ia.js';

export { contentBlockRefs, csvCells, csvParagraphs, expandContentBlocks, iaAuthorship, kindOfBlock } from './ia.js';
export type { ContentBlockRef, ContentBlockExpansion } from './ia.js';

export type TextBundleApp = 'ulysses' | 'bear' | 'ia-writer' | 'generic';

/** What the app mapping did, as codes the preview names in the writer's language (the package carries no words). */
export type TextBundleNotice =
  | { kind: 'ulysses-comments'; count: number }
  | { kind: 'bear-tags'; count: number }
  | { kind: 'ia-authorship' }
  | { kind: 'ia-content-blocks'; count: number }
  | { kind: 'ia-csv'; count: number }
  | { kind: 'ia-block-missing'; paths: readonly string[] }
  | { kind: 'ia-block-unsupported'; paths: readonly string[] }
  | { kind: 'bear-dates'; count: number }
  | { kind: 'fountain-bundles'; count: number };

/** One note of a many-bundle container: a Bear backup's note, a Ulysses group's sheet. */
export interface TextBundleNote {
  /** The bundle's folder in the archive, e.g. `Bear Notes/ABC.textbundle`. */
  readonly path: string;
  readonly title: string;
  /** Bear tags, in the order the note wrote them. */
  readonly keywords: readonly string[];
  /** The note's own front-matter facts key (its `text.md` path). */
  readonly unit: string;
  /** Whether this bundle's body is Markdown or a Fountain script. */
  readonly kind: 'markdown' | 'fountain';
  /** ISO dates from `info.json`, when the app wrote them. The project has no date field; the preview keeps them as a note line. */
  readonly created?: string;
  readonly modified?: string;
}

export interface TextBundleImport {
  document: ImportDocument;
  frontMatter: Record<string, MarkdownFileFacts>;
  title: string;
  assetData: Map<string, Uint8Array>;
  app: TextBundleApp;
  notices: TextBundleNotice[];
  /** Every bundle the container holds, in import order. One entry for a lone TextBundle. */
  bundles: readonly TextBundleNote[];
  /** `single` for one bundle, `bear-backup` for a `.bear2bk`, `group` for a Ulysses group or any other many-bundle container. */
  container: 'single' | 'bear-backup' | 'group';
}

export type TextBundleError =
  | { kind: 'no-text' }
  | { kind: 'fountain'; text: string }
  | { kind: 'ask-encoding' }
  | { kind: 'too-large'; bytes: number; limit: number }
  | { kind: 'too-many-lines'; lines: number; limit: number }
  | { kind: 'archive'; message: string };

export type TextBundleResult = { ok: true; value: TextBundleImport } | { ok: false; error: TextBundleError };

export interface TextBundleReadOptions {
  /** The chooser's file name ended in `.bear2bk`, the only signal a zip of one Bear note carries outside its bytes. */
  readonly bearBackup?: boolean;
}

const TEXT_NAMES = ['text.md', 'text.markdown', 'text.mdown', 'text.mkd'];

/** Name the app from info.json's creatorIdentifier, falling back to the bundle's shape. */
export function appOf(info: Record<string, unknown>): TextBundleApp {
  const creator = typeof info['creatorIdentifier'] === 'string' ? (info['creatorIdentifier'] as string).toLowerCase() : '';
  if (creator.includes('ulysses')) return 'ulysses';
  if (creator.includes('bear')) return 'bear';
  if (creator.includes('iawriter') || creator.includes('ia-writer') || creator.includes('pro.writer')) return 'ia-writer';
  return 'generic';
}

/** Ulysses: `%%` comments (a whole line or inline, to the line's end) and `++inline++` comments become notes, never dropped. */
export function ulyssesComments(text: string): { body: string; notes: string[] } {
  const notes: string[] = [];
  let body = text.replace(/%%([^\n]*)/g, (_whole, inner: string) => {
    const clean = inner.trim();
    if (clean !== '') notes.push(clean);
    return '';
  });
  body = body.replace(/\+\+([^+\n]+)\+\+/g, (_whole, inner: string) => {
    const clean = inner.trim();
    if (clean !== '') notes.push(clean);
    return '';
  });
  return { body, notes };
}

/** Bear: `#tag`, `#nested/tag`, closed `#multi word tag#` collected as keywords in the order written; a leading H1 equal to the title is stripped. */
export function bearTags(text: string, title: string): { body: string; keywords: string[] } {
  const keywords: string[] = [];
  const seen = new Set<string>();
  const add = (tag: string): void => {
    const clean = tag.trim();
    if (clean !== '' && !seen.has(clean)) {
      seen.add(clean);
      keywords.push(clean);
    }
  };
  // Scan once, so a closed multi-word tag and an open tag keep the order the note wrote them in, with no backtracking over untrusted text.
  let body = '';
  let at = 0;
  while (at < text.length) {
    const hash = text.indexOf('#', at);
    if (hash < 0) {
      body += text.slice(at);
      break;
    }
    body += text.slice(at, hash);
    if ((hash !== 0 && !/\s/.test(text[hash - 1] as string)) || hash + 1 >= text.length) {
      body += '#';
      at = hash + 1;
      continue;
    }
    const close = text.slice(hash + 1).search(/[#\n]/);
    const closedEnd = close < 0 ? -1 : hash + 1 + close;
    if (closedEnd > hash + 1 && text[closedEnd] === '#') {
      const closed = text.slice(hash + 1, closedEnd);
      if (/\s/.test(closed) && closed.trim() !== '' && !/^\s|\s$/.test(closed)) {
        add(closed);
        at = closedEnd + 1;
        continue;
      }
    }
    const first = text[hash + 1] as string;
    if (!/[\p{L}\p{N}\p{M}_]/u.test(first)) {
      body += '#';
      at = hash + 1;
      continue;
    }
    let end = hash + 1;
    while (end < text.length && /[\p{L}\p{N}\p{M}_/-]/u.test(text[end] as string)) end += 1;
    add(text.slice(hash + 1, end));
    at = end;
  }
  if (title !== '') {
    body = body.replace(new RegExp(`^\\s*#\\s+${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\n`), '');
  }
  return { body, keywords };
}

/** One bundle's files in the archive: its text, and the `info.json` beside it. */
interface BundleFiles {
  readonly dir: string;
  readonly textPath: string;
  readonly infoPath: string | undefined;
  readonly kind: 'markdown' | 'fountain';
}

const dirOf = (path: string): string => path.split('/').slice(0, -1).join('/');
const baseOf = (path: string): string => path.split('/').pop() ?? path;

/**
 * A bundle folder and a relative picture target joined into one container path, with `.` and `..` walked. `null` when the target
 * climbs out of the container, which no entry can answer. A Ulysses sheet reaches its group's pictures with `../assets/x.png`, so
 * the climb is the ordinary case rather than an attack.
 */
function withinContainer(dir: string, target: string): string | null {
  const parts: string[] = dir === '' ? [] : dir.split('/');
  for (const part of target.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

/**
 * Every bundle the container holds, in natural path order. A `.bear2bk` and a Ulysses group hold many; a TextPack holds one.
 * `info.json`'s Fountain type chooses `text.fountain` before a Markdown name in its own bundle; a stray `text.fountain` beside a
 * Markdown bundle is not evidence, while a bundle with no Markdown body is a Fountain bundle of its own.
 */
async function bundleFilesOf(archive: ImportArchive): Promise<BundleFiles[]> {
  const paths = archive.entries.map((entry) => entry.path);
  const fountainTypes = new Set<string>();
  for (const infoPath of paths.filter((path) => baseOf(path) === 'info.json')) {
    const read = await archive.read(infoPath);
    if (!read.ok) continue;
    try {
      const info = JSON.parse(new TextDecoder().decode(read.value)) as Record<string, unknown>;
      const type = typeof info['type'] === 'string' ? info['type'].toLowerCase() : '';
      if (type.includes('fountain')) fountainTypes.add(dirOf(infoPath));
    } catch {
      // A malformed info.json is not Fountain evidence.
    }
  }

  const markdown = new Map<string, string[]>();
  const fountain = new Map<string, string[]>();
  for (const path of paths) {
    const dir = dirOf(path);
    if (TEXT_NAMES.includes(baseOf(path))) markdown.set(dir, [...(markdown.get(dir) ?? []), path]);
    if (baseOf(path) === 'text.fountain') fountain.set(dir, [...(fountain.get(dir) ?? []), path]);
  }
  const infoAt = (dir: string): string | undefined => paths.find((path) => dirOf(path) === dir && baseOf(path) === 'info.json');
  const out: BundleFiles[] = [];
  for (const dir of new Set([...markdown.keys(), ...fountain.keys()])) {
    const markdownPaths = markdown.get(dir) ?? [];
    const fountainPaths = fountain.get(dir) ?? [];
    if (fountainTypes.has(dir)) {
      const textPath = fountainPaths[0] ?? markdownPaths[0];
      if (textPath !== undefined) out.push({ dir, textPath, infoPath: infoAt(dir), kind: 'fountain' });
      continue;
    }
    for (const textPath of markdownPaths) out.push({ dir, textPath, infoPath: infoAt(dir), kind: 'markdown' });
    if (markdownPaths.length === 0 && fountainPaths[0] !== undefined) out.push({ dir, textPath: fountainPaths[0], infoPath: infoAt(dir), kind: 'fountain' });
  }
  return out.sort((a, b) => naturalCompare(a.textPath, b.textPath));
}

const stringOf = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** The dates `info.json` carries: the TextBundle fields, or Bear's own dictionary in a `.bear2bk`. */
export function bundleDates(info: Record<string, unknown>): { created?: string; modified?: string } {
  const bear = info['net.shinyfrog.bear'];
  const own = typeof bear === 'object' && bear !== null ? (bear as Record<string, unknown>) : {};
  const created = stringOf(info['creationDate']) ?? stringOf(own['creationDate']);
  const modified = stringOf(info['modificationDate']) ?? stringOf(own['modificationDate']);
  return { ...(created === undefined ? {} : { created }), ...(modified === undefined ? {} : { modified }) };
}

/** One bundle read and mapped: its app, its body after that app's mapping, and what the mapping kept aside. */
interface MappedBundle {
  readonly files: BundleFiles;
  readonly app: TextBundleApp;
  readonly title: string;
  readonly text: string;
  readonly notes: string[];
  readonly keywords: string[];
  readonly created?: string;
  readonly modified?: string;
  readonly authorship: boolean;
  readonly kind: 'markdown' | 'fountain';
}

async function readBundle(archive: ImportArchive, files: BundleFiles): Promise<{ ok: true; value: MappedBundle } | { ok: false; error: TextBundleError }> {
  let info: Record<string, unknown> = {};
  if (files.infoPath !== undefined) {
    const read = await archive.read(files.infoPath);
    if (read.ok) {
      try {
        const parsed: unknown = JSON.parse(new TextDecoder().decode(read.value));
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) info = parsed as Record<string, unknown>;
      } catch {
        info = {};
      }
    }
  }
  const app = appOf(info);
  const read = await archive.read(files.textPath);
  if (!read.ok) return { ok: false, error: { kind: 'archive', message: read.error.message } };
  const decoded = decodePlainText(read.value);
  if (decoded.status === 'ask') return { ok: false, error: { kind: 'ask-encoding' } };
  if (decoded.status === 'too-large') return { ok: false, error: { kind: 'too-large', bytes: decoded.bytes, limit: decoded.limit } };
  if (decoded.status === 'too-many-lines') return { ok: false, error: { kind: 'too-many-lines', lines: decoded.lines, limit: decoded.limit } };

  let text = decoded.text;
  const notes: string[] = [];
  let keywords: string[] = [];
  const title = stringOf(info['title']) ?? '';
  let authorship = false;

  if (app === 'ulysses') {
    const result = ulyssesComments(text);
    text = result.body;
    notes.push(...result.notes);
  } else if (app === 'bear') {
    const result = bearTags(text, title);
    text = result.body;
    keywords = result.keywords;
  } else if (app === 'ia-writer') {
    const result = iaAuthorship(text);
    text = result.body;
    authorship = result.stripped;
  }
  return { ok: true, value: { files, app, title, text, notes, keywords, ...bundleDates(info), authorship, kind: files.kind } };
}

/** The archive's text files by path, for Content Blocks: read only when a body actually names one. */
async function textFilesOf(archive: ImportArchive, paths: readonly string[]): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const path of paths) {
    if (!/\.(md|markdown|mdown|mkd|txt|csv|tsv)$/i.test(path)) continue;
    const read = await archive.read(path);
    if (!read.ok) continue;
    const decoded = decodePlainText(read.value);
    if (decoded.status !== 'decoded') continue;
    files.set(path, decoded.text);
    // A block is rooted at its bundle, so `Book.textbundle/chapters/one.md` answers to `/chapters/one.md`; the basename still
    // answers for the common flat export, without hiding the deeper exact path.
    const marker = '.textbundle/';
    const bundleAt = path.toLowerCase().lastIndexOf(marker);
    if (bundleAt >= 0) {
      const inside = path.slice(bundleAt + marker.length);
      if (!files.has(inside)) files.set(inside, decoded.text);
    }
    const base = baseOf(path);
    if (!files.has(base)) files.set(base, decoded.text);
  }
  return files;
}

/** A Content Block lookup first answers inside the bundle that names it; only a path absent there falls back to the container. */
function scopedTextFiles(files: ReadonlyMap<string, string>, paths: readonly string[], dir: string): Map<string, string> {
  const scoped = new Map(files);
  const prefix = dir === '' ? '' : `${dir}/`;
  for (const path of paths) {
    if (dir !== '' && !path.startsWith(prefix)) continue;
    const text = files.get(path);
    if (text === undefined) continue;
    const inside = dir === '' ? path : path.slice(prefix.length);
    if (inside !== '') scoped.set(inside, text);
    scoped.set(baseOf(inside), text);
  }
  return scoped;
}

export type TextBundleInspection = { readonly kind: 'markdown' } | { readonly kind: 'fountain'; readonly text: string };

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

async function fountainError(archive: ImportArchive, path: string): Promise<TextBundleResult> {
  const read = await archive.read(path);
  if (!read.ok) return { ok: false, error: { kind: 'archive', message: read.error.message } };
  const decoded = decodePlainText(read.value);
  if (decoded.status === 'ask') return { ok: false, error: { kind: 'ask-encoding' } };
  if (decoded.status === 'too-large') return { ok: false, error: { kind: 'too-large', bytes: decoded.bytes, limit: decoded.limit } };
  if (decoded.status === 'too-many-lines') return { ok: false, error: { kind: 'too-many-lines', lines: decoded.lines, limit: decoded.limit } };
  return { ok: false, error: { kind: 'fountain', text: decoded.text } };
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
  const refused = new Map<string, PictureRefusal>();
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

  const fallbackTitle = (bundle: MappedBundle): string => {
    const folder = baseOf(bundle.files.dir);
    if (/\.textbundle$/i.test(folder)) return folder.replace(/\.textbundle$/i, '');
    return baseOf(bundle.files.textPath).replace(/\.(md|markdown|mdown|mkd|fountain)$/i, '');
  };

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
      notes.push({
        path: bundle.files.dir === '' ? baseOf(bundle.files.textPath) : bundle.files.dir,
        title: noteTitle,
        kind: 'fountain',
        keywords: [],
        unit,
        ...(bundle.created === undefined ? {} : { created: bundle.created }),
        ...(bundle.modified === undefined ? {} : { modified: bundle.modified }),
      });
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
    notes.push({
      path: bundle.files.dir === '' ? baseOf(bundle.files.textPath) : bundle.files.dir,
      title: noteTitle,
      kind: 'markdown',
      keywords: bundle.keywords,
      unit,
      ...(bundle.created === undefined ? {} : { created: bundle.created }),
      ...(bundle.modified === undefined ? {} : { modified: bundle.modified }),
    });
  }

  // Resolve each picture against its own bundle's assets/ first, then anywhere in the container.
  for (const asset of assets) {
    const held = imageTargets.get(asset.ref);
    if (held === undefined) continue;
    let decoded = held.target;
    try {
      decoded = decodeURIComponent(held.target);
    } catch {
      decoded = held.target;
    }
    const clean = decoded.replace(/[?#].*$/, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith('//')) continue; // remote: never fetched here
    const own = withinContainer(held.dir, clean);
    const ownAssets = withinContainer(held.dir === '' ? 'assets' : `${held.dir}/assets`, clean);
    const root = withinContainer('', clean);
    const candidates = [
      own,
      ownAssets,
      root,
      root === null || root === '' ? null : `assets/${root}`,
      ...paths.filter((path) => own !== null && (path.endsWith(`/${own}`) || path === own)),
    ].filter((path): path is string => path !== null && path !== '');
    for (const candidate of candidates) {
      if (archive.entry(candidate) === undefined) continue;
      const bytes = await archive.read(candidate);
      if (!bytes.ok) continue;
      const why = pictureRefusal(bytes.value);
      if (why !== undefined) {
        refused.set(asset.ref, why);
        break;
      }
      assetData.set(asset.ref, bytes.value);
      asset.bytes = bytes.value.length;
      asset.name = baseOf(candidate);
      break;
    }
  }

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



