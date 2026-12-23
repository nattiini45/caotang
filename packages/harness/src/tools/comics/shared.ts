/**
 * What the comic tools share: the node filters each selector resolves against, the speaker resolver the pure
 * planners take, the coverage count `comic.scriptFromPages` replaces, and the book param all three declare.
 */

import { COMIC_SCRIPT_KIND } from '@caotang/bus';
import { speakerResolver } from '@caotang/comic';
import type { ProjectState } from '@caotang/store';

import type { NodeFilter } from '../../resolve.js';
import { param } from '../../schema.js';

/** The comic book param all three tools open with. */
export const bookParam = param.string('The comic book: a folder title, or its id. An ambiguous title lists its candidates.', { nonBlank: true });

/** The node filters the selectors resolve against: a comic book, a comic page, a comic script. */
export const COMIC_BOOK: NodeFilter = (node) => node.type === 'folder' && node.kind === 'comic';
export const COMIC_PAGE: NodeFilter = (node) => node.type === 'comic-page';
export const COMIC_SCRIPT: NodeFilter = (node) => node.type === 'document' && node.kind === COMIC_SCRIPT_KIND;

/** The codex name resolver the pure planners take: a script speaker name to the one entry it stands for. */
export function speakerIdOf(state: ProjectState) {
  return speakerResolver((state.manifest.codex ?? []).map((entry) => ({ id: entry.id, name: entry.name, aliases: entry.aliases })));
}

/** How many of a page's panels' coverage entries are this script's, the count `comic.scriptFromPages` replaces. */
export function coverageCountOf(node: { readonly comicPage?: Readonly<Record<string, unknown>> }, docId: string | undefined): number {
  if (docId === undefined || node.comicPage === undefined) return 0;
  const panels = Array.isArray(node.comicPage['panels']) ? (node.comicPage['panels'] as unknown[]) : [];
  let count = 0;
  for (const panel of panels) {
    if (typeof panel !== 'object' || panel === null || !Array.isArray((panel as Record<string, unknown>)['script'])) continue;
    for (const entry of (panel as Record<string, unknown>)['script'] as unknown[]) {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        (entry as Record<string, unknown>)['kind'] === 'comic-script-line' &&
        (entry as Record<string, unknown>)['docId'] === docId
      ) {
        count += 1;
      }
    }
  }
  return count;
}
