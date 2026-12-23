/**
 * The table import's timeline shaping (#288, #289): timeline rows become the proposed binder tree (part/chapter/scene
 * folders from the folder markers, each scene's story-day offsets from the day-zero anchor), the codex entities the
 * rows name, and the plotline threads with their fallback payoff. Pure: `table-source.ts` reads, maps and commits;
 * this module turns the mapped timeline rows into what the preview shows.
 */

/* lingui-set comment="The CSV/TSV table import. Interpolated values: file, column, value and row name text; count, rows, line and limit are counts; encoding is an encoding's name." */

import { t } from '@lingui/core/macro';
import type { MappedTimelineRow } from '@caotang/import-table';

import type { PreviewLoss, PreviewNode, PreviewSettings } from './model.js';
import { wordsIn } from './source-factory.js';

/** The chip id of the timeline's day-zero anchor. */
export const DAY_ZERO = 'table-day-zero';

/** The codex entities a timeline's rows name, each with its type: a POV or participant is a character, a location a location. */
export function timelineEntities(rows: readonly MappedTimelineRow[]): Map<string, string> {
  const entities = new Map<string, string>();
  for (const row of rows) {
    if (row.pov !== undefined && row.pov !== '') entities.set(row.pov, 'character');
    for (const name of row.participants) entities.set(name, 'character');
    for (const name of row.locations) entities.set(name, 'location');
  }
  return entities;
}


type MutablePreviewNode = {
  -readonly [K in keyof PreviewNode]: PreviewNode[K];
} & { children?: MutablePreviewNode[] };

export const orderedTimelineRows = (rows: readonly MappedTimelineRow[]): MappedTimelineRow[] =>
  rows.length > 0 && rows.every((row) => row.order !== undefined) ? [...rows].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) : [...rows];

export const timelineTree = (rows: readonly MappedTimelineRow[], settings: PreviewSettings): { tree: PreviewNode[]; losses: PreviewLoss[]; scenes: number; words: number } => {
  const losses: PreviewLoss[] = [];
  const ordered = orderedTimelineRows(rows);
  const absolute = ordered.flatMap((row) => row.startAbsolute === true && row.start !== undefined ? [row.start] : []);
  const chosen = settings.chips[DAY_ZERO];
  const chosenRow = chosen?.startsWith('row:') === true ? ordered.find((row) => `row:${row.row}` === chosen) : undefined;
  const anchor = chosenRow?.start !== undefined ? chosenRow.start : absolute.length === 0 ? 0 : Math.min(...absolute);
  const roots: MutablePreviewNode[] = [];
  const scenes: MutablePreviewNode[] = [];
  let words = 0;

  const folderAt = (path: readonly string[], block: number): MutablePreviewNode => {
    let list = roots;
    let folder: MutablePreviewNode | undefined;
    for (const [depth, title] of path.entries()) {
      folder = list.find((node) => node.title === title && node.children !== undefined) as MutablePreviewNode | undefined;
      if (folder === undefined) {
        folder = { id: `folder-${path.slice(0, depth + 1).join('\u001f')}`, role: 'chapter', title, startBlock: block, endBlock: block, words: 0, children: [] };
        list.push(folder);
      }
      folder.endBlock = block;
      list = folder.children as MutablePreviewNode[];
    }
    return folder as MutablePreviewNode;
  };

  for (const [index, row] of ordered.entries()) {
    const body = row.body || row.summary;
    const bodyWords = wordsIn(body);
    const start = row.start === undefined ? undefined : row.start - (row.startAbsolute === true ? anchor : 0);
    words += bodyWords;
    const sceneMeta: NonNullable<PreviewNode['sceneMeta']> = {
      ...(row.pov === undefined ? {} : { pov: row.pov }),
      ...(start === undefined ? {} : { dayOffset: start }),
      ...(row.duration === undefined ? {} : { durationDays: row.duration }),
      ...(row.participants.length === 0 ? {} : { expectedPresent: row.participants }),
      ...(row.locations.length === 0 ? {} : { locations: row.locations }),
      ...(row.part?.trim().toLowerCase() === 'prologue' || row.part?.trim().toLowerCase() === 'epilogue' ? { storyPart: row.part.trim().toLowerCase() as 'prologue' | 'epilogue' } : row.part?.trim().toLowerCase() === 'main' ? { mainStory: true } : {}),
    };
    const scene: MutablePreviewNode = {
      id: `scene-${index}`,
      role: 'scene',
      title: row.title,
      startBlock: index,
      endBlock: index,
      words: bodyWords,
      body,
      synopsis: row.summary,
      ...(Object.keys(sceneMeta).length === 0 ? {} : { sceneMeta }),
    };
    scenes.push(scene);
    const marker = row.folder?.trim() ?? '';
    const path = marker === '' || marker.toLowerCase() === 'main' ? [t`Imported timeline`] : marker.split('/').map((part) => part.trim()).filter((part) => part !== '');
    const folder = folderAt(path.length === 0 ? [t`Imported timeline`] : path, index);
    folder.endBlock = index;
    (folder.children as MutablePreviewNode[]).push(scene);
  }

  // Import arcs as Caotang threads. The format carries no payoff scene, so the last scene in reading order is the fallback payoff;
  // a one-scene import cannot use itself as payoff and names the loss instead.
  const fallback = scenes[scenes.length - 1];
  const missingArcs = new Set<string>();
  for (const row of ordered) {
    if (row.arcs.length === 0) continue;
    const scene = scenes[ordered.indexOf(row)] as MutablePreviewNode;
    const payoff = fallback === scene && scenes.length > 1 ? scenes[0] : fallback;
    if (payoff === undefined || payoff === scene) {
      for (const arc of row.arcs) missingArcs.add(arc);
      continue;
    }
    scene.sceneMeta = { ...(scene.sceneMeta ?? {}), threads: row.arcs.map((arc) => ({ id: arc, payoff: `pending-node:${payoff.id}`, note: t`Imported plotline` })) };
  }
  if (missingArcs.size > 0) losses.push({ message: t`A plotline needs a different scene as its payoff, so a one-scene import cannot keep it: ${{ value: [...missingArcs].join(', ') }}` });
  return { tree: roots, losses, scenes: scenes.length, words };
};
