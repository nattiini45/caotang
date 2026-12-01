/**
 * The Obsidian vault reader (#281, epic #263): reads a vault (a folder or its zip) over the Markdown
 * reader. It skips `.obsidian/`, `.trash/`, templates, `.canvas` and `.base`, names the Longform index,
 * classifies codex notes, resolves each manuscript note's Obsidian syntax and attachments, and hands
 * the manuscript to the Markdown reader. No DOM, no third-party dependencies.
 */

import type { ImportDocument } from '@caotang/import-core';
import { parseMarkdownBody, splitFrontMatter, mapFrontMatter, mapScalarFields, dropUnresolvedPictures, pictureRefusal, naturalCompare, type MarkdownFileFacts } from '@caotang/import-markdown';
import type { ImportArchive } from '@caotang/import-read/zip';
import { parseFrontMatterFields, type FrontMatterField } from '@caotang/store/frontmatter';
import { preprocessObsidian } from './obsidian.js';
import { parseLongformIndex, chooseDraft, type LongformIndex, type LongformScene } from './longform.js';
import { classifyCodexNote, resolveAttachment, type CodexType } from './vault.js';

export interface ObsidianCodexNote {
  readonly path: string;
  readonly name: string;
  readonly type: CodexType;
  readonly aliases: readonly string[];
  readonly keywords: readonly string[];
  readonly body: string;
  /** Outgoing relations named by link properties, by the linked note name. */
  readonly relations: readonly { readonly target: string }[];
}

export interface ObsidianOptions {
  /** The Longform draft to read; absent or unknown, the highest draft. */
  readonly draftNumber?: number;
  /** Bring scenes the index does not list in under one `Unlisted scenes` heading. */
  readonly unlisted?: boolean;
}

export interface ObsidianImport {
  document: ImportDocument;
  frontMatter: Record<string, MarkdownFileFacts>;
  title: string;
  assetData: Map<string, Uint8Array>;
  codex: readonly ObsidianCodexNote[];
  longform: LongformIndex | null;
  /** Every Longform index the vault holds, so the preview can offer the drafts. */
  drafts: readonly LongformIndex[];
  /** Manuscript notes the chosen Longform index does not list. */
  unlisted: readonly string[];
  /** Index-listed scene titles no note in the vault resolves. */
  missing: readonly string[];
  /** Whether those unlisted scenes were imported in this read. */
  unlistedImported: boolean;
  /** Notes left out without importing: `.obsidian/`, `.trash/`, templates, `.canvas`, `.base`. */
  skipped: readonly string[];
  /** How much Obsidian syntax the reader resolved, for the report. */
  resolved: { wikilinks: number; highlights: number; callouts: number; blockIds: number; dataview: number; comments: number };
}

export type ObsidianError = { kind: 'no-markdown' } | { kind: 'archive'; message: string };
export type ObsidianResult = { ok: true; value: ObsidianImport } | { ok: false; error: ObsidianError };

const MD_EXT = /\.(md|markdown|mdown|mkd)$/i;

type CodexDraft = Omit<ObsidianCodexNote, 'body'> & {
  readonly body: string;
  readonly embeds: ReturnType<typeof preprocessObsidian>['embeds'];
  readonly properties: readonly string[];
  readonly comments: readonly string[];
};

const scalarOf = (field: FrontMatterField | undefined): string | undefined => {
  if (field === undefined) return undefined;
  if (field.inline !== undefined) return field.inline.join(', ');
  return field.scalar ?? undefined;
};

const listOf = (field: FrontMatterField | undefined): string[] => {
  if (field === undefined) return [];
  if (field.inline !== undefined) return [...field.inline];
  const scalar = scalarOf(field);
  return scalar === undefined || scalar === '' ? [] : scalar.split(',').map((item) => item.trim()).filter((item) => item !== '');
};

const valueText = (field: FrontMatterField): string => scalarOf(field) ?? '';

const relationTargets = (fields: ReadonlyMap<string, FrontMatterField>, dataview: Record<string, string> = {}): { target: string }[] => {
  const out: { target: string }[] = [];
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(dataview)) values.set(key, value);
  for (const [key, field] of fields) values.set(key, valueText(field));
  for (const [key, value] of values) {
    if (['title', 'aliases', 'type', 'category', 'tags'].includes(key.toLowerCase())) continue;
    const link = value.match(/^\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]$/);
    if (link !== null && (link[1] ?? '') !== '') out.push({ target: link[1] as string });
  }
  return out;
};

const propertyLines = (fields: ReadonlyMap<string, FrontMatterField>): string[] => {
  const out: string[] = [];
  for (const [key, field] of fields) {
    if (['title', 'aliases', 'type', 'category', 'tags'].includes(key.toLowerCase())) continue;
    const value = valueText(field);
    if (value !== '') out.push(`${key}: ${value}`);
  }
  return out;
};

/** Whether a vault path is a note the import reads (not config, trash, a template, a canvas or a base). */
function isNote(path: string): boolean {
  if (!MD_EXT.test(path)) return false;
  const lower = path.toLowerCase();
  if (lower.startsWith('.obsidian/') || lower.includes('/.obsidian/') || lower.startsWith('.trash/') || lower.includes('/.trash/')) return false;
  if (lower.includes('/templates/') || lower.startsWith('templates/')) return false;
  return true;
}

function isSkipped(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.startsWith('.obsidian/') || lower.includes('/.obsidian/') || lower.startsWith('.trash/') || lower.includes('/.trash/') || lower.endsWith('.canvas') || lower.endsWith('.base') || lower.includes('/templates/') || lower.startsWith('templates/');
}

/** Read an Obsidian vault opened as an archive. */
export async function readObsidianVault(archive: ImportArchive, options: ObsidianOptions = {}): Promise<ObsidianResult> {
  const paths = archive.entries.map((entry) => entry.path);
  const notePaths = paths.filter(isNote).sort(naturalCompare);
  const skipped = [...paths.filter(isSkipped)];
  if (notePaths.length === 0) return { ok: false, error: { kind: 'no-markdown' } };

  // The vault's attachment folder, from .obsidian/app.json when it is there.
  let attachmentFolder = '';
  let newLinkFormat = 'shortest';
  const appPath = paths.find((path) => path.toLowerCase().endsWith('.obsidian/app.json'));
  if (appPath !== undefined) {
    const read = await archive.read(appPath);
    if (read.ok) {
      try {
        const app = JSON.parse(new TextDecoder().decode(read.value)) as Record<string, unknown>;
        if (typeof app['attachmentFolderPath'] === 'string') attachmentFolder = app['attachmentFolderPath'];
        if (typeof app['newLinkFormat'] === 'string') newLinkFormat = app['newLinkFormat'];
      } catch {
        attachmentFolder = '';
      }
    }
  }

  const codex: ObsidianCodexNote[] = [];
  const codexDrafts = new Map<string, CodexDraft>();
  const frontMatter: Record<string, MarkdownFileFacts> = {};
  const blocks: ImportDocument['blocks'] = [];
  const footnotes: NonNullable<ImportDocument['footnotes']> = [];
  const readerLosses: NonNullable<ImportDocument['losses']> = [];
  const manuscriptNotes = new Map<string, { body: string; parsed: ReturnType<typeof parseMarkdownBody>; embeds: ReturnType<typeof preprocessObsidian>['embeds']; index: number }>();
  const embedDefs = new Map<string, { target: string; notePath: string }>();
  const assetData = new Map<string, Uint8Array>();
  const drafts: LongformIndex[] = [];
  let title = '';
  const embedTargets = new Map<string, { target: string; notePath: string }>();
  const resolved = { wikilinks: 0, highlights: 0, callouts: 0, blockIds: 0, dataview: 0, comments: 0 };

  for (const [noteIndex, path] of notePaths.entries()) {
    const read = await archive.read(path);
    if (!read.ok) return { ok: false, error: { kind: 'archive', message: read.error.message } };
    const text = new TextDecoder().decode(read.value);
    const split = splitFrontMatter(text);

    // A Longform index names the project; keep the highest draft.
    if (split.front !== null) {
      const index = parseLongformIndex(split.front.split('\n'));
      if (index !== null) {
        drafts.push(index);
        if (title === '' && index.title !== '') title = index.title;
        if (index.format !== 'single') continue;
      }
    }

    const pre = preprocessObsidian(split.body, String(noteIndex));
    resolved.wikilinks += pre.wikilinks;
    resolved.highlights += pre.highlights;
    resolved.callouts += pre.callouts;
    resolved.blockIds += pre.blockIds;
    resolved.dataview += Object.keys(pre.dataview).length;
    resolved.comments += pre.notes.length;
    const mapped = split.front !== null && split.format !== null ? mapFrontMatter(split.front, split.format) : null;
    // Dataview fields map like front matter (known keys become scene facts, the rest notes); front matter wins.
    const dataviewMapped = Object.keys(pre.dataview).length > 0 ? mapScalarFields(pre.dataview) : null;
    const fields = split.front !== null && split.format === 'yaml' ? parseFrontMatterFields(split.front) : new Map<string, FrontMatterField>();
    const props: Record<string, string> = {};
    for (const [key, field] of fields) props[key] = valueText(field);
    const aliases = listOf(fields.get('aliases'));
    const tagKeywords = listOf(fields.get('tags'));
    const keywords = [...new Set([...tagKeywords, ...pre.keywords])];

    const name = (path.split('/').pop() ?? path).replace(MD_EXT, '');
    let bodyWithImages = pre.body;
    for (const embed of pre.embeds) {
      embedDefs.set(embed.token, { target: embed.target, notePath: path });
      if (embed.isImage) bodyWithImages = bodyWithImages.split(embed.token).join(`![${embed.alt}](${embed.token})`);
    }

    const type = classifyCodexNote(path, props, keywords);
    if (type !== null) {
      const kept = [...propertyLines(fields), ...Object.entries(pre.dataview).map(([key, value]) => `${key}: ${value}`)];
      codexDrafts.set(path, {
        path,
        name: props['title'] ?? name,
        type,
        aliases,
        keywords,
        body: bodyWithImages,
        relations: relationTargets(fields, pre.dataview),
        embeds: pre.embeds,
        properties: kept,
        comments: pre.notes,
      });
      continue;
    }

    // A manuscript note: its front-matter and Dataview facts and its preprocessed body become blocks.
    const fileName = path;
    if (mapped !== null || dataviewMapped !== null || pre.notes.length > 0 || pre.keywords.length > 0) {
      const scene = { ...(dataviewMapped?.scene ?? {}), ...(mapped?.scene ?? {}) };
      const notes = [dataviewMapped?.notes ?? '', mapped?.notes ?? '', ...pre.notes].filter((n) => n !== '').join('\n');
      frontMatter[fileName] = { scene, notes };
    }
    const noteTitle = mapped?.metadata.title ?? dataviewMapped?.metadata.title;
    if (title === '' && noteTitle !== undefined && noteTitle !== '') title = noteTitle;
    const bodyForParse = bodyWithImages;
    const parsed = parseMarkdownBody(bodyForParse, fileName, String(noteIndex));
    manuscriptNotes.set(path, { body: bodyForParse, parsed, embeds: pre.embeds, index: noteIndex });
    // Merge the note's tags into its scene keywords.
    const facts = frontMatter[fileName];
    if (facts !== undefined && pre.keywords.length > 0) facts.scene.keywords = [...(facts.scene.keywords ?? []), ...pre.keywords];
  }

  const highest = chooseDraft(drafts);
  const named = options.draftNumber === undefined ? undefined : drafts.find((index) => index.draftNumber === options.draftNumber);
  const longform = named ?? highest;
  if (longform !== null && longform.ignoredFiles.length > 0) {
    const ignored = new Set(longform.ignoredFiles);
    const isIgnored = (path: string): boolean => ignored.has(path) || ignored.has((path.split('/').pop() ?? path).replace(MD_EXT, ''));
    for (const path of [...manuscriptNotes.keys()]) {
      if (!isIgnored(path)) continue;
      manuscriptNotes.delete(path);
      if (!skipped.includes(path)) skipped.push(path);
    }
    for (const path of [...codexDrafts.keys()]) {
      if (isIgnored(path)) codexDrafts.delete(path);
    }
  }

  // Build the block list: a Longform index orders its scenes and nests Parts as folders (decision 2); otherwise natural order.
  // Note embeds `![[Other]]` inline the target note's body (default on, cycle guard); image embeds stay tokens.
  const noteByName = new Map<string, string>();
  for (const path of manuscriptNotes.keys()) {
    const name = (path.split('/').pop() ?? path).replace(MD_EXT, '');
    if (!noteByName.has(name)) noteByName.set(name, path);
  }
  for (const path of codexDrafts.keys()) {
    const name = (path.split('/').pop() ?? path).replace(MD_EXT, '');
    if (!noteByName.has(name)) noteByName.set(name, path);
  }
  const inlineBody = (path: string, seen: ReadonlySet<string>, imageEmbeds: { token: string; target: string; notePath: string }[]): string => {
    const note = manuscriptNotes.get(path) ?? codexDrafts.get(path);
    if (note === undefined) return '';
    let body = note.body;
    for (const embed of note.embeds) {
      if (embed.isImage) {
        imageEmbeds.push({ token: embed.token, target: embed.target, notePath: path });
        continue;
      }
      const targetName = embed.target.split('#')[0] ?? embed.target;
      const targetPath = noteByName.get(targetName);
      if (targetPath === undefined || seen.has(targetPath)) {
        body = body.split(embed.token).join(embed.alt !== '' ? embed.alt : targetName);
        continue;
      }
      const inlined = inlineBody(targetPath, new Set([...seen, path]), imageEmbeds);
      body = body.split(embed.token).join(inlined);
    }
    return body;
  };
  const appendParsed = (parsed: ReturnType<typeof parseMarkdownBody>, noteIndex: number): void => {
    const labelOf = new Map<string, string>();
    for (const fn of parsed.footnotes) labelOf.set(fn.label, `${noteIndex + 1}-${fn.label}`);
    const unitBlocks = parsed.blocks.map((block) => {
      if (block.kind !== 'heading' && block.kind !== 'para' && block.kind !== 'other') return block;
      let md = block.md;
      for (const [label, namespaced] of labelOf) md = md.split(`[^${label}]`).join(`[^${namespaced}]`);
      if (block.kind === 'other') return { ...block, md };
      let text = block.text;
      for (const [label, namespaced] of labelOf) text = text.split(`[^${label}]`).join(`[^${namespaced}]`);
      return { ...block, md, text };
    });
    const offset = blocks.length;
    blocks.push(...unitBlocks);
    for (const fn of parsed.footnotes) footnotes.push({ ...fn, label: labelOf.get(fn.label) ?? fn.label, blockIndex: fn.blockIndex + offset });
    readerLosses.push(...parsed.losses);
  };

  const emitNote = (path: string): void => {
    const note = manuscriptNotes.get(path);
    if (note === undefined) return;
    if (note.embeds.some((embed) => !embed.isImage)) {
      const imageEmbeds: { token: string; target: string; notePath: string }[] = [];
      const inlined = inlineBody(path, new Set([path]), imageEmbeds);
      const reparsed = parseMarkdownBody(inlined, path, String(note.index));
      appendParsed(reparsed, note.index);
      for (const [token, rawTarget] of reparsed.imageTargets) embedTargets.set(token, embedDefs.get(rawTarget) ?? { target: rawTarget, notePath: path });
    } else {
      appendParsed(note.parsed, note.index);
      for (const [token, rawTarget] of note.parsed.imageTargets) embedTargets.set(token, embedDefs.get(rawTarget) ?? { target: rawTarget, notePath: path });
    }
  };
  let unlisted: string[] = [];
  const missing: string[] = [];
  if (longform !== null && longform.format === 'scenes' && longform.scenes.length > 0) {
    // The index's title is the book title (a Title-styled heading), so a single Part below it is not mistaken for the title.
    if (longform.title !== '') blocks.push({ kind: 'heading', level: 1, text: longform.title, md: `# ${longform.title}`, src: { styleName: 'Title' } });
    const byTitle = new Map<string, string>();
    for (const path of manuscriptNotes.keys()) {
      const name = (path.split('/').pop() ?? path).replace(MD_EXT, '');
      if (!byTitle.has(name)) byTitle.set(name, path);
    }
    const used = new Set<string>();
    const emitScene = (scene: LongformScene, inPart: boolean, depth = 0): void => {
      if (scene.children !== undefined && scene.children.length > 0) {
        const level = Math.min(6, depth + 1);
        blocks.push({ kind: 'heading', level, text: scene.title, md: `${'#'.repeat(level)} ${scene.title}`, src: { part: true, partDepth: depth } });
        for (const child of scene.children) emitScene(child, true, depth + 1);
        return;
      }
      const path = byTitle.get(scene.title);
      if (path === undefined) {
        if (!missing.includes(scene.title)) missing.push(scene.title);
        return;
      }
      used.add(path);
      const level = Math.min(6, depth + 2);
      blocks.push({ kind: 'heading', level, text: scene.title, md: `${'#'.repeat(level)} ${scene.title}`, src: { sourceUnit: path, chapter: true, partDepth: depth, ...(inPart ? {} : { topLevel: true }) } });
      emitNote(path);
    };
    for (const scene of longform.scenes) emitScene(scene, false);
    unlisted = [...manuscriptNotes.keys()].filter((path) => !used.has(path));
    if (options.unlisted === true && unlisted.length > 0) {
      blocks.push({ kind: 'heading', level: 1, text: 'Unlisted scenes', md: `# Unlisted scenes`, src: { part: true } });
      for (const path of unlisted) {
        const name = (path.split('/').pop() ?? path).replace(MD_EXT, '');
        blocks.push({ kind: 'heading', level: 2, text: name, md: `## ${name}`, src: { sourceUnit: path } });
        emitNote(path);
      }
    }
  } else {
    for (const path of manuscriptNotes.keys()) emitNote(path);
  }

  if (blocks.length === 0 && codexDrafts.size === 0) return { ok: false, error: { kind: 'no-markdown' } };
  const codexBodies: { draft: CodexDraft; body: string }[] = [];
  for (const [path, draft] of codexDrafts) {
    const imageEmbeds: { token: string; target: string; notePath: string }[] = [];
    const body = inlineBody(path, new Set([path]), imageEmbeds);
    for (const embed of imageEmbeds) embedTargets.set(embed.token, { target: embed.target, notePath: embed.notePath });
    codexBodies.push({ draft, body });
  }

  // Resolve image embeds against the vault, honouring the attachment folder. A picture with no usable bytes
  // never reaches the manuscript as an internal ref: its alt text stays and the target is a loss.
  const assets: NonNullable<ImportDocument['assets']> = [];
  const targets = new Map<string, string>();
  for (const [token, { target, notePath }] of embedTargets) {
    if (!/\.(png|jpe?g|gif|svg|webp|bmp|avif|tiff?)$/i.test(target)) continue;
    targets.set(token, target);
    const resolved = resolveAttachment(target, notePath, paths, attachmentFolder, newLinkFormat);
    if (resolved === null) continue;
    const read = await archive.read(resolved);
    if (!read.ok || pictureRefusal(read.value) !== undefined) continue;
    const bytes = read.value.slice();
    assetData.set(token, bytes);
    assets.push({ ref: token, name: resolved.split('/').pop() ?? target, bytes: bytes.length });
  }
  const blockCount = blocks.length;
  const footnoteBlocks = footnotes.map((fn) => ({ kind: 'para' as const, md: fn.md, text: fn.md }));
  const codexBlocks = codexBodies.map(({ body }) => ({ kind: 'para' as const, md: body, text: body }));
  const dropped = dropUnresolvedPictures([...blocks, ...footnoteBlocks, ...codexBlocks], new Set(assetData.keys()), targets);
  const keptBlocks = dropped.blocks.slice(0, blockCount);
  const keptFootnotes = footnotes.map((fn, index) => {
    const rewritten = dropped.blocks[blockCount + index];
    return rewritten !== undefined && rewritten.kind === 'para' ? { ...fn, md: rewritten.md } : fn;
  });
  for (const [index, { draft }] of codexBodies.entries()) {
    const rewritten = dropped.blocks[blockCount + footnoteBlocks.length + index];
    const resolvedBody = rewritten !== undefined && rewritten.kind === 'para' ? rewritten.md : codexBodies[index]?.body ?? '';
    const body = [
      resolvedBody.trim(),
      ...(draft.properties.length === 0 ? [] : [draft.properties.join('\n')]),
      ...(draft.comments.length === 0 ? [] : [`Comments\n${draft.comments.map((note) => `- ${note}`).join('\n')}`]),
    ].filter((part) => part !== '').join('\n\n');
    codex.push({
      path: draft.path,
      name: draft.name,
      type: draft.type,
      aliases: draft.aliases,
      keywords: draft.keywords,
      body,
      relations: draft.relations,
    });
  }
  if (missing.length > 0) {
    readerLosses.push({
      code: 'unsupported',
      message: `${missing.join(', ')} ${missing.length === 1 ? 'is a scene the Longform index names but the vault does not hold' : 'are scenes the Longform index names but the vault does not hold'}.`,
      count: missing.length,
    });
  }
  const document: ImportDocument = { blocks: keptBlocks, footnotes: keptFootnotes, losses: [...readerLosses, ...dropped.losses], assets };

  return {
    ok: true,
    value: {
      document,
      frontMatter,
      title: title !== '' ? title : (notePaths[0] ?? 'Vault').split('/')[0] ?? 'Vault',
      assetData,
      codex,
      longform,
      drafts,
      unlisted,
      missing,
      unlistedImported: options.unlisted === true && unlisted.length > 0,
      skipped,
      resolved,
    },
  };
}
