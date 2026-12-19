/**
 * The Obsidian note reader (#281): the vault's attachment configuration and the walk over every note — front matter
 * split and mapped, Dataview fields, tags and aliases, ribbon embeds replaced by image Markdown, codex notes drafted
 * and manuscript notes parsed. Returns the vault's note tables and the count of Obsidian syntax it resolved.
 */

import type { MarkdownFileFacts } from '@caotang/import-markdown';
import { mapFrontMatter, mapScalarFields, parseMarkdownBody, splitFrontMatter } from '@caotang/import-markdown';
import type { ImportArchive } from '@caotang/import-read/zip';
import { parseFrontMatterFields, type FrontMatterField } from '@caotang/store/frontmatter';

import { listOf, MD_EXT, propertyLines, relationTargets, valueText } from './fields.js';
import { parseLongformIndex, type LongformIndex } from './longform.js';
import { preprocessObsidian } from './obsidian.js';
import type { ObsidianCodexNote, ObsidianError, ObsidianImport } from './types.js';
import { classifyCodexNote } from './vault.js';

/** A codex note as drafted while the vault is read, before its body's embeds are resolved. */
export interface CodexDraft extends Omit<ObsidianCodexNote, 'body'> {
  readonly body: string;
  readonly embeds: ReturnType<typeof preprocessObsidian>['embeds'];
  readonly properties: readonly string[];
  readonly comments: readonly string[];
}

/** A manuscript note as read: its body with images, its parsed blocks, its embeds and its note index. */
export interface ManuscriptNote {
  readonly body: string;
  readonly parsed: ReturnType<typeof parseMarkdownBody>;
  readonly embeds: ReturnType<typeof preprocessObsidian>['embeds'];
  readonly index: number;
}

/** The vault-level state the reader carries from the note walk. */
export interface VaultNotes {
  readonly codexDrafts: Map<string, CodexDraft>;
  readonly manuscriptNotes: Map<string, ManuscriptNote>;
  readonly frontMatter: Record<string, MarkdownFileFacts>;
  readonly embedDefs: Map<string, { target: string; notePath: string }>;
  readonly drafts: LongformIndex[];
  readonly title: string;
  readonly resolved: ObsidianImport['resolved'];
}

export type NotesResult = { readonly ok: true; readonly value: VaultNotes } | { readonly ok: false; readonly error: ObsidianError };

/** The vault's attachment folder configuration, from `.obsidian/app.json` when it is there. */
export async function readAppConfig(archive: ImportArchive, paths: readonly string[]): Promise<{ attachmentFolder: string; newLinkFormat: string }> {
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
  return { attachmentFolder, newLinkFormat };
}

/** Walk every note in the vault, classifying codex notes and parsing manuscript notes. */
export async function readNotes(archive: ImportArchive, notePaths: readonly string[]): Promise<NotesResult> {
  const codexDrafts = new Map<string, CodexDraft>();
  const frontMatter: Record<string, MarkdownFileFacts> = {};
  const manuscriptNotes = new Map<string, ManuscriptNote>();
  const embedDefs = new Map<string, { target: string; notePath: string }>();
  const drafts: LongformIndex[] = [];
  let title = '';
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

  return { ok: true, value: { codexDrafts, manuscriptNotes, frontMatter, embedDefs, drafts, title, resolved } };
}
