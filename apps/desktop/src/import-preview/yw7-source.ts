/**
 * The yWriter import on the shared preview (#291, epic #263). A `.yw7` project is one XML file (UTF-8 or UTF-16):
 * parts from section-start chapters, chapters and scenes with the scene's text, synopsis, tags and notes. The
 * declared cast, point of view, day offsets and durations ride the scene declarations to the timeline when the
 * project holds a coherence file; clock times, calendar dates and sub-day lengths stay in the notes. Characters,
 * places and items become codex rows. Nothing is written until Import, which commits one `binder.importTree`.
 */

/* lingui-set comment="The yWriter import. Interpolated values: file (the file's name), count (scenes, chapters, codex entries)" */

import { plural, t } from '@lingui/core/macro';
import type { Yw7Error, Yw7Import, Yw7Loss, Yw7Scene } from '@caotang/import-yw7';

import type { ImportPreviewSource, PreviewBlock, PreviewCodexRow, PreviewNode, PreviewPlan, PreviewSettings, ScanExtra } from './model.js';
import { ReaderHost } from './reader-host.js';
import type { ReaderOpen } from './reader-protocol.js';

/** The reader's refusal, in the writer's words. */
export function yw7ErrorText(error: Yw7Error): string {
  switch (error.kind) {
    case 'not-yw7':
      return t`This is not a yWriter project. In yWriter, keep the project as a .yw7 file.`;
    case 'too-large':
      return t`This yWriter file is too large to import.`;
    case 'bad-xml': {
      const message = error.message;
      return t`This yWriter file could not be read: ${message}`;
    }
    case 'empty':
      return t`This yWriter file carries no chapters, scenes or entries.`;
  }
}


/** One reader loss in the writer's interface language. */
export function yw7LossText(loss: Yw7Loss): string {
  const title = loss.title ?? '';
  const value = loss.value ?? '';
  const count = loss.count ?? 0;
  if (loss.code === 'markup-underline') return plural(count, { one: 'underlined passage that kept its words but not its underline', other: 'underlined passages that kept their words but not their underline' });
  if (loss.code === 'markup-tag') return plural(count, { one: 'unknown yWriter markup tag that kept its words but not its formatting', other: 'unknown yWriter markup tags that kept their words but not their formatting' });
  if (loss.subject === 'image') return t`The picture “${value}” of “${title}” is named but is not in the file.`;
  if (loss.subject === 'unused-scene') {
    const kind = loss.detail ?? 'unused';
    return t`“${title}” is a yWriter ${kind} scene. It stays in the manuscript with the ${kind} keyword; Caotang has no compile exclusion for it.`;
  }
  if (loss.subject === 'invalid-date') return t`The date “${value}” of “${title}” could not be read as a calendar date.`;
  if (loss.subject === 'research-chapter') return t`“${title}” is not a manuscript chapter; its scenes went to Research with it.`;
  if (loss.subject === 'truncated-title') return t`The title of “${title}” is too long; text after ${value} characters is left out.`;
  if (loss.subject === 'truncated-body') return t`“${title}” is longer than one scene can hold; the text after one million characters is left out.`;
  if (loss.subject === 'truncated-notes') {
    const detail = loss.detail ?? 'notes';
    if (detail === 'synopsis') return t`The synopsis of “${title}” is too long; text after ${value} characters is left out.`;
    if (detail === 'goal') return t`The goal of “${title}” is too long; text after ${value} characters is left out.`;
    if (detail === 'conflict') return t`The conflict of “${title}” is too long; text after ${value} characters is left out.`;
    if (detail === 'outcome') return t`The outcome of “${title}” is too long; text after ${value} characters is left out.`;
    if (detail === 'description') return t`The description of “${title}” is too long; text after ${value} characters is left out.`;
    if (detail === 'biography') return t`The biography of “${title}” is too long; text after ${value} characters is left out.`;
    if (detail === 'goals') return t`The goals of “${title}” are too long; text after ${value} characters is left out.`;
    if (detail === 'notes') return t`The notes of “${title}” are too long; text after ${value} characters is left out.`;
    return t`A field of “${title}” is too long; text after ${value} characters is left out.`;
  }
  if (loss.code === 'clock-time') return t`The clock time of “${title}” sits in its notes: the timeline counts days.`;
  if (loss.code === 'calendar-date') return t`The date “${value}” of “${title}” is re-anchored to a story day; its exact date sits in its notes.`;
  if (loss.code === 'sub-day-duration') return t`The sub-day duration of “${title}” sits in its notes: durations are whole days.`;
  return loss.message ?? loss.code;
}

const DAY_ZERO = 'yw7-day-zero';
const DAY_ZERO_PAGE = 'yw7-day-zero-page';
const DAY_ZERO_PAGE_SIZE = 30;

const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;

/** A `.yw7` project in the preview, read in the Worker. */
export function yw7PreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  const host = new ReaderHost();
  const openReq: ReaderOpen = { kind: 'open', reader: 'yw7', bytes };
  let current: Yw7Import | null = null;
  let loaded = false;
  let currentSettings: PreviewSettings = { chips: {}, options: {} };

  const sceneNode = (scene: Yw7Scene, index: number, blocks: PreviewBlock[], dayOffset: number | undefined): PreviewNode => {
    const start = blocks.length;
    for (const line of scene.body.split('\n')) {
      if (line.trim() === '') continue;
      if (line.startsWith('#')) blocks.push({ kind: 'heading', text: line.replace(/^#+\s*/, '') });
      else blocks.push({ kind: 'para', text: line });
    }
    const notes = [...scene.notes];
    return {
      id: `yw7-scene-${scene.id}-${index}`,
      role: 'scene',
      title: scene.title,
      startBlock: start,
      endBlock: blocks.length - 1,
      words: wordsIn(`${scene.synopsis} ${scene.body}`),
      ...(scene.synopsis === '' ? {} : { synopsis: scene.synopsis }),
      ...(scene.body === '' ? {} : { body: scene.body }),
      ...(scene.keywords.length === 0 ? {} : { keywords: scene.keywords }),
      ...(notes.length === 0 ? {} : { notes: notes.join('\n') }),
      ...(scene.status === undefined ? {} : { fields: { Status: scene.status } }),
      ...(scene.pov === undefined && dayOffset === undefined && scene.durationDays === undefined && scene.expectedPresent.length === 0 && scene.locations.length === 0 ? {} : { sceneMeta: {
        ...(scene.pov === undefined ? {} : { pov: scene.pov }),
        ...(dayOffset === undefined ? {} : { dayOffset: dayOffset }),
        ...(scene.durationDays === undefined ? {} : { durationDays: scene.durationDays }),
        ...(scene.expectedPresent.length === 0 ? {} : { expectedPresent: [...scene.expectedPresent] }),
        ...(scene.locations.length === 0 ? {} : { locations: [...scene.locations] }),
      } }),
    };
  };

  const allScenes = (): { scene: Yw7Scene; chapter: string }[] => (current?.parts ?? []).flatMap((part) => part.chapters.flatMap((chapter) => chapter.scenes.map((scene) => ({ scene, chapter: chapter.title }))));
  const datedScenes = (): { scene: Yw7Scene; chapter: string }[] => allScenes().filter(({ scene }) => scene.absoluteDay !== undefined);

  const plan = (settings: PreviewSettings): PreviewPlan => {
    const blocks: PreviewBlock[] = [];
    const tree: PreviewNode[] = [];
    const read = current;
    const dated = datedScenes();
    const chosen = settings.chips[DAY_ZERO];
    const chosenScene = chosen?.startsWith('scene:') === true ? dated.find(({ scene }) => `scene:${scene.id}` === chosen)?.scene : undefined;
    const anchor = chosenScene?.absoluteDay ?? (dated.length === 0 ? 0 : Math.min(...dated.map(({ scene }) => scene.absoluteDay ?? 0)));
    let scenes = 0;
    let chapters = 0;
    if (read !== null) {
      for (const [partIndex, part] of read.parts.entries()) {
        const children = part.chapters.map((chapter) => {
          chapters += 1;
          const chapterChildren = chapter.scenes.map((scene, index) => {
            scenes += 1;
            return sceneNode(scene, index, blocks, scene.absoluteDay === undefined ? scene.dayOffset : scene.absoluteDay - anchor);
          });
          const start = blocks.length;
          const node: PreviewNode = {
            id: `yw7-chapter-${chapter.id}`,
            role: 'chapter',
            title: chapter.title,
            startBlock: start,
            endBlock: Math.max(start, blocks.length - 1),
            words: wordsIn(chapter.synopsis),
            ...(chapter.synopsis === '' ? {} : { synopsis: chapter.synopsis }),
            children: chapterChildren,
          };
          return node;
        });
        tree.push({ id: `yw7-part-${partIndex}`, role: 'part', title: part.title, startBlock: 0, endBlock: 0, words: 0, children });
      }
      for (const [index, doc] of read.research.entries()) {
        const start = blocks.length;
        for (const line of doc.body.split('\n')) {
          if (line.trim() === '') continue;
          if (line.startsWith('#')) blocks.push({ kind: 'heading', text: line.replace(/^#+\s*/, '') });
          else blocks.push({ kind: 'para', text: line });
        }
        tree.push({ id: `yw7-note-${index}`, role: 'back', title: doc.title, startBlock: start, endBlock: Math.max(start, blocks.length - 1), words: wordsIn(doc.body), body: doc.body, place: 'research' });
      }
    }
    const span = (node: PreviewNode): void => {
      const children = node.children ?? [];
      if (children.length === 0) return;
      for (const child of children) span(child);
      (node as { startBlock: number }).startBlock = Math.min(...children.map((child) => child.startBlock));
      (node as { endBlock: number }).endBlock = Math.max(...children.map((child) => child.endBlock));
    };
    for (const root of tree) span(root);
    return {
      blocks,
      markers: [],
      tree,
      counts: {
        words: blocks.reduce((sum, block) => sum + wordsIn(block.text), 0),
        parts: read?.parts.length ?? 0,
        chapters,
        scenes,
        images: 0,
        comments: 0,
        footnotes: 0,
      },
      losses: (read?.losses ?? []).map((loss) => ({ message: yw7LossText(loss), ...(loss.count === undefined ? {} : { count: loss.count }) })),
      flags: [],
    };
  };

  return {
    fileName,
    // The file already names its parts, chapters and scenes, so the manual split/merge controls would not mean anything here.
    readOnly: true,
    title: t`Import “${{ file: fileName }}”`,
    load: async (progress, signal) => {
      progress(t`Reading ${{ file: fileName }}…`);
      await host.open(openReq, signal);
      const reply = await host.read({ kind: 'read', reader: 'yw7' }, signal);
      if (reply.kind !== 'yw7') throw new Error(t`It is not a yWriter import.`);
      if (!reply.result.ok) throw new Error(yw7ErrorText(reply.result.error));
      current = reply.result.value;
      loaded = true;
    },
    prepare: async (settings) => { currentSettings = settings; },
    prepared: () => loaded,
    dispose: () => host.dispose(),
    chips: () => {
      const dated = datedScenes();
      if (dated.length === 0) return [];
      const pageCount = Math.ceil(dated.length / DAY_ZERO_PAGE_SIZE);
      const rawPage = Number(currentSettings.chips[DAY_ZERO_PAGE] ?? '0');
      const page = Number.isSafeInteger(rawPage) ? Math.min(Math.max(rawPage, 0), pageCount - 1) : 0;
      const shown = dated.slice(page * DAY_ZERO_PAGE_SIZE, (page + 1) * DAY_ZERO_PAGE_SIZE);
      const chosen = currentSettings.chips[DAY_ZERO];
      const chosenRow = chosen?.startsWith('scene:') === true ? dated.find(({ scene }) => `scene:${scene.id}` === chosen) : undefined;
      const rows = chosenRow !== undefined && !shown.includes(chosenRow) ? [...shown, chosenRow] : shown;
      const chip = {
        id: DAY_ZERO,
        label: t`Day zero`,
        value: currentSettings.chips[DAY_ZERO] ?? 'earliest',
        options: [{ value: 'earliest', label: t`The earliest dated scene` }, ...rows.map(({ scene, chapter }) => ({ value: `scene:${scene.id}`, label: t`${{ scene: scene.title }} — ${{ chapter }}` }))],
      };
      if (pageCount <= 1) return [chip];
      const first = page * DAY_ZERO_PAGE_SIZE + 1;
      const last = Math.min(dated.length, (page + 1) * DAY_ZERO_PAGE_SIZE);
      return [chip, {
        id: DAY_ZERO_PAGE,
        label: t`Dated scenes`,
        value: String(page),
        options: Array.from({ length: pageCount }, (_, index) => {
          const start = index * DAY_ZERO_PAGE_SIZE + 1;
          const end = Math.min(dated.length, (index + 1) * DAY_ZERO_PAGE_SIZE);
          return { value: String(index), label: t`Scenes ${{ first: start }}–${{ last: end }}` };
        }),
      }];
    },
    options: () => [],
    plan,
    fields: () => {
      const statuses = (current?.parts ?? []).flatMap((part) => part.chapters.flatMap((chapter) => chapter.scenes.flatMap((scene) => (scene.status === undefined ? [] : [scene.status]))));
      if (statuses.length === 0) return [];
      return [{ key: 'Status', count: statuses.length, samples: [...new Set(statuses)], suggested: 'status' as const }];
    },
    metadata: () => ({ ...(current?.project.title === undefined ? {} : { title: current.project.title }), ...(current?.project.author === undefined ? {} : { author: current.project.author }) }),
    codexRows: (): PreviewCodexRow[] => {
      const read = current;
      if (read === null) return [];
      return read.codex.map((row) => ({
        id: `yw7-${row.kind}-${row.id}`,
        name: row.name,
        type: row.kind === 'item' ? 'object' : row.kind,
        ...(row.aliases.length === 0 ? {} : { aliases: row.aliases }),
        page: row.page,
        preferPage: true,
      }));
    },
    // Titles are imported text too, and the tree scan reads bodies, notes and synopses rather than titles.
    scanExtra: (): ScanExtra[] => {
      const read = current;
      if (read === null) return [];
      const titles = [...read.parts.flatMap((part) => [part.title, ...part.chapters.flatMap((chapter) => [chapter.title, ...chapter.scenes.map((scene) => scene.title)])]), ...read.research.map((doc) => doc.title)];
      return titles.length === 0 ? [] : [{ label: t`Titles`, text: titles.join('\n') }];
    },
    report: () => {
      const read = current;
      if (read === null) return [];
      const lists = [];
      const carried: string[] = [];
      const sceneCount = read.parts.reduce((sum, part) => sum + part.chapters.reduce((inner, chapter) => inner + chapter.scenes.length, 0), 0);
      const chapterCount = read.parts.reduce((sum, part) => sum + part.chapters.length, 0);
      if (sceneCount > 0) carried.push(plural(sceneCount, { one: '# scene', other: '# scenes' }));
      if (chapterCount > 0) carried.push(plural(chapterCount, { one: '# chapter', other: '# chapters' }));
      const codexCount = read.codex.length;
      if (codexCount > 0) carried.push(plural(codexCount, { one: '# character, place or item is offered as a codex entry with its own page', other: '# characters, places and items are offered as codex entries with their own pages' }));
      if (read.research.length > 0) {
        const notes = read.research.length;
        carried.push(plural(notes, { one: '# note or non-manuscript chapter became a Research document', other: '# notes and non-manuscript chapters became Research documents' }));
      }
      lists.push({ heading: t`yWriter`, label: t`What the project carried`, lines: carried });
      const approximated: string[] = [];
      if (read.project.title !== undefined || read.project.author !== undefined || read.project.wordTarget !== undefined) approximated.push(t`The project title, author and word target stay on a Research document; the open project's details and goals are unchanged.`);
      const clocks = read.losses.filter((loss) => loss.code === 'clock-time' || loss.code === 'calendar-date' || loss.code === 'sub-day-duration').length;
      if (clocks > 0) approximated.push(plural(clocks, { one: 'One clock time, date or sub-day length sits in the scene’s notes: the timeline counts whole days only', other: '# clock times, dates or sub-day lengths sit in the scenes’ notes: the timeline counts whole days only' }));
      if (approximated.length > 0) lists.push({ heading: t`yWriter`, label: t`What was approximated`, lines: approximated });
      return lists;
    },
    importLabel: () => {
      const read = current;
      const scenes = read === null ? 0 : read.parts.reduce((sum, part) => sum + part.chapters.reduce((inner, chapter) => inner + chapter.scenes.length, 0), 0) + read.research.length;
      return scenes === 0 ? t`Import` : plural(scenes, { one: 'Import # document', other: 'Import # documents' });
    },
  };
}
