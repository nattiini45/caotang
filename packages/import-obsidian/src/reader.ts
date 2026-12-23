/**
 * The Obsidian vault reader (#281, epic #263): reads a vault (a folder or its zip) over the Markdown
 * reader. It skips `.obsidian/`, `.trash/`, templates, `.canvas` and `.base`, names the Longform index,
 * classifies codex notes, resolves each manuscript note's Obsidian syntax and attachments, and hands
 * the manuscript to the Markdown reader. No DOM, no third-party dependencies.
 *
 * The reader is the sequence: pick the note paths, read the vault configuration and the notes (`notes.ts`),
 * choose and apply the Longform draft, build the block hierarchy (`hierarchy.ts`), inline the codex bodies,
 * resolve their image embeds (`pictures.ts`) and drop the pictures that resolved to nothing.
 */

import type { ImportDocument } from '@caotang/import-core';
import { dropUnresolvedPictures, naturalCompare } from '@caotang/import-markdown';
import type { ImportArchive } from '@caotang/import-read/zip';

import { makeInliner, type ImageEmbed } from './embeds.js';
import { isNote, isSkipped, MD_EXT } from './fields.js';
import { buildHierarchy } from './hierarchy.js';
import { chooseDraft } from './longform.js';
import { readAppConfig, readNotes, type CodexDraft } from './notes.js';
import { resolveVaultPictures } from './pictures.js';
import type { ObsidianCodexNote, ObsidianOptions, ObsidianResult } from './types.js';

export type { ObsidianCodexNote, ObsidianError, ObsidianImport, ObsidianOptions, ObsidianResult } from './types.js';

/** Read an Obsidian vault opened as an archive. */
export async function readObsidianVault(archive: ImportArchive, options: ObsidianOptions = {}): Promise<ObsidianResult> {
  const paths = archive.entries.map((entry) => entry.path);
  const notePaths = paths.filter(isNote).sort(naturalCompare);
  const skipped = [...paths.filter(isSkipped)];
  if (notePaths.length === 0) return { ok: false, error: { kind: 'no-markdown' } };

  const config = await readAppConfig(archive, paths);
  const notes = await readNotes(archive, notePaths);
  if (!notes.ok) return { ok: false, error: notes.error };
  const { codexDrafts, manuscriptNotes, frontMatter, embedDefs, drafts, title, resolved } = notes.value;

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

  const hierarchy = buildHierarchy({ manuscriptNotes, codexDrafts, longform, embedDefs, unlisted: options.unlisted === true });
  const { blocks, footnotes, losses: readerLosses, embedTargets, unlisted, missing } = hierarchy;

  if (blocks.length === 0 && codexDrafts.size === 0) return { ok: false, error: { kind: 'no-markdown' } };
  const codex: ObsidianCodexNote[] = [];
  const assetData = new Map<string, Uint8Array>();
  const inlineBody = makeInliner(manuscriptNotes, codexDrafts);
  const codexBodies: { draft: CodexDraft; body: string }[] = [];
  for (const [path, draft] of codexDrafts) {
    const imageEmbeds: ImageEmbed[] = [];
    const body = inlineBody(path, new Set([path]), imageEmbeds);
    for (const embed of imageEmbeds) embedTargets.set(embed.token, { target: embed.target, notePath: embed.notePath });
    codexBodies.push({ draft, body });
  }

  const { assets, targets } = await resolveVaultPictures({
    archive,
    paths,
    attachmentFolder: config.attachmentFolder,
    newLinkFormat: config.newLinkFormat,
    embedTargets,
    assetData,
  });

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
