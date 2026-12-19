/**
 * The Obsidian manuscript hierarchy (#281): the block list a vault's manuscript becomes. A Longform index orders its
 * scenes and nests Parts as folders (decision 2); otherwise notes come in natural order. Note embeds inline the target
 * note's body with a cycle guard, footnotes are namespaced per note, and scenes the index names but no note carries
 * are collected as missing.
 */

import type { ImportBlock, ImportDocument } from '@caotang/import-core';
import { parseMarkdownBody } from '@caotang/import-markdown';

import { makeInliner, type EmbedTarget, type ImageEmbed } from './embeds.js';
import { MD_EXT } from './fields.js';
import type { LongformIndex, LongformScene } from './longform.js';
import type { CodexDraft, ManuscriptNote } from './notes.js';

export interface HierarchyInputs {
  readonly manuscriptNotes: ReadonlyMap<string, ManuscriptNote>;
  readonly codexDrafts: ReadonlyMap<string, CodexDraft>;
  readonly longform: LongformIndex | null;
  readonly embedDefs: ReadonlyMap<string, { target: string; notePath: string }>;
  /** Bring scenes the index does not list in under one `Unlisted scenes` heading. */
  readonly unlisted: boolean;
}

export interface HierarchyResult {
  readonly blocks: ImportDocument['blocks'];
  readonly footnotes: NonNullable<ImportDocument['footnotes']>;
  readonly losses: NonNullable<ImportDocument['losses']>;
  readonly embedTargets: Map<string, EmbedTarget>;
  readonly unlisted: string[];
  readonly missing: string[];
}

/** Build the manuscript's blocks, footnotes, losses and embed targets from the vault's notes. */
export function buildHierarchy(inputs: HierarchyInputs): HierarchyResult {
  const { manuscriptNotes, codexDrafts, longform, embedDefs } = inputs;
  const blocks: ImportBlock[] = [];
  const footnotes: NonNullable<ImportDocument['footnotes']> = [];
  const readerLosses: NonNullable<ImportDocument['losses']> = [];
  const embedTargets = new Map<string, EmbedTarget>();

  // Build the block list: a Longform index orders its scenes and nests Parts as folders (decision 2); otherwise natural order.
  // Note embeds `![[Other]]` inline the target note's body (default on, cycle guard); image embeds stay tokens.
  const inlineBody = makeInliner(manuscriptNotes, codexDrafts);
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
      const imageEmbeds: ImageEmbed[] = [];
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
    if (inputs.unlisted && unlisted.length > 0) {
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

  return { blocks, footnotes, losses: readerLosses, embedTargets, unlisted, missing };
}
