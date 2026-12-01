/**
 * The AV episodes a deterministic scan reads (av-script.md §7). An episode is a document, so the snapshot's scanned
 * ids decide which episodes the input carries; a document scope that names an episode reads it, and one outside the
 * scan's document scope is not read.
 */

import { isEpisodeDocument, parseEpisode, readShowMeta, showFolderOf } from '@caotang/script';
import { getBody, type CodexEntry, type ProjectState } from '@caotang/store';

import type { AvScriptFact } from './checks/common.js';

/** Every AV episode in tree order, parsed with its own show's settings and the project's codex. */
export function avScriptsOf(state: ProjectState, entries: readonly CodexEntry[], scannedDocIds?: ReadonlySet<string>): AvScriptFact[] {
  const episodes: AvScriptFact[] = [];
  for (const node of state.manifest.tree) {
    if (!isEpisodeDocument(node) || (scannedDocIds !== undefined && !scannedDocIds.has(node.id))) continue;
    const show = showFolderOf(state, node.id);
    const showMeta = readShowMeta(show?.showMeta).meta;
    const body = getBody(state, node.id);
    episodes.push({
      docId: node.id,
      title: node.title || node.id,
      body,
      ...(showMeta.targetRuntimeSec === undefined ? {} : { targetRuntimeSec: showMeta.targetRuntimeSec }),
      episode: parseEpisode(body, { show: showMeta, codex: entries }),
    });
  }
  return episodes;
}
