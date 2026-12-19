/**
 * The Obsidian note-embed inliner (#281): `![[Other]]` embeds inline another note's body, following link targets by
 * note name with a cycle guard; an image embed stays a token and is listed for the vault reader to resolve. Shared by
 * the manuscript hierarchy and the codex body builder, so both inline and collect embeds the same way.
 */

import { MD_EXT } from './fields.js';
import type { ObsidianEmbed } from './obsidian.js';

/** One image embed collected for the vault reader to resolve against the vault's files. */
export interface EmbedTarget {
  target: string;
  notePath: string;
}

/** An image embed as its body carried it: its token beside the resolved target. */
export interface ImageEmbed extends EmbedTarget {
  token: string;
}

/** The part of a note an inline embed reads: its body and the embeds it carries. */
export interface InlineSource {
  readonly body: string;
  readonly embeds: readonly ObsidianEmbed[];
}

/** Build the inliner over the manuscript and codex notes; it resolves link targets by note name. */
export function makeInliner(manuscriptNotes: ReadonlyMap<string, InlineSource>, codexDrafts: ReadonlyMap<string, InlineSource>): (path: string, seen: ReadonlySet<string>, imageEmbeds: ImageEmbed[]) => string {
  const noteByName = new Map<string, string>();
  for (const path of manuscriptNotes.keys()) {
    const name = (path.split('/').pop() ?? path).replace(MD_EXT, '');
    if (!noteByName.has(name)) noteByName.set(name, path);
  }
  for (const path of codexDrafts.keys()) {
    const name = (path.split('/').pop() ?? path).replace(MD_EXT, '');
    if (!noteByName.has(name)) noteByName.set(name, path);
  }
  const inlineBody = (path: string, seen: ReadonlySet<string>, imageEmbeds: ImageEmbed[]): string => {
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
  return inlineBody;
}
