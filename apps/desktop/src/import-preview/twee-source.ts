/**
 * The Twine/Twee import on the shared preview (issues #267 and #285). Twee text, one published Twine HTML story and a
 * Twine archive all read in the preview's Worker; the main thread only receives the parsed plans. One chosen story becomes
 * one dialogue container, so the tree is read-only and **Import** writes it with `dialogue.importInk`, one undo step.
 * Nothing is written on Cancel.
 */

/* lingui-set comment="The Twine/Twee import. Interpolated values: knot is a passage name; file, story and title are names; count is a count." */

import { plural, t } from '@lingui/core/macro';

import { describeTweeReport, type TwineImport, type TwineStoryImport } from '@caotang/dialogue';

import type { ProjectSession } from '../app/session.js';
import type { ImportPreviewSource, PreviewBlock, PreviewMarker, PreviewPlan, PreviewSettings } from './model.js';
import { ReaderHost } from './reader-host.js';

/** The Ink knot heading the Twee planner writes for each passage. */
const KNOT = /^={2,}\s*(.+?)\s*={2,}\s*$/;
const STORY_CHIP = 'story';

function wordsIn(text: string): number {
  return text.split(/\s+/).filter((word) => word !== '').length;
}

function containerPreview(story: TwineStoryImport): PreviewPlan {
  const container = story.plan.container;
  const title = container?.title ?? story.title;
  const blocks: PreviewBlock[] = [];
  const markers: PreviewMarker[] = [];
  for (const line of (container?.body ?? '').split('\n')) {
    if (line.trim() === '') continue;
    const knot = KNOT.exec(line);
    if (knot !== null) {
      markers.push({ blockIndex: blocks.length, kind: 'scene', reason: t`passage “${{ knot: knot[1] ?? '' }}” becomes a knot` });
      blocks.push({ kind: 'heading', text: knot[1] ?? line });
    } else {
      blocks.push({ kind: 'para', text: line });
    }
  }
  const words = blocks.reduce((sum, block) => sum + (block.kind === 'para' ? wordsIn(block.text) : 0), 0);
  return {
    blocks,
    markers,
    tree: [
      {
        id: 'container',
        role: 'container',
        title,
        startBlock: 0,
        endBlock: Math.max(0, blocks.length - 1),
        words,
        body: container?.body ?? '',
        ...(story.tags.length > 0 ? { keywords: story.tags } : {}),
      },
    ],
    counts: { words, parts: 0, chapters: 0, scenes: story.plan.report.passages, images: 0, comments: 0, footnotes: 0 },
    losses: [],
    flags: [],
  };
}

export function tweePreviewSource(options: {
  readonly fileName: string;
  readonly bytes: Uint8Array;
  /** Writes the chosen container (one `dialogue.importInk`) and returns the completion sentence the dialog reports or carries into the project it opens. */
  readonly write: (story: TwineStoryImport, session: ProjectSession) => Promise<{ readonly ok: true; readonly message?: string } | { readonly ok: false; readonly message: string }>;
}): ImportPreviewSource {
  const { fileName, bytes } = options;
  const host = new ReaderHost();
  let twine: TwineImport | null = null;
  let selectedKey = '';

  const stories = () => twine?.stories ?? [];
  const selectedStory = (settings?: PreviewSettings): TwineStoryImport | undefined => {
    const all = stories();
    const asked = settings?.chips[STORY_CHIP];
    const story = all.find((candidate) => candidate.key === asked) ?? all.find((candidate) => candidate.key === selectedKey) ?? all[0];
    if (story !== undefined) selectedKey = story.key;
    return story;
  };

  return {
    fileName,
    title: t`Import “${{ file: fileName }}”`,
    intro: t`This Twine story becomes one dialogue container. Read what the import changes first.`,
    readOnly: true,
    load: async (progress, signal) => {
      progress(t`Reading ${{ file: fileName }}…`);
      await host.open({ kind: 'open', reader: 'twine', bytes, fileName }, signal);
      const reply = await host.read({ kind: 'read', reader: 'twine' }, signal);
      if (reply.kind !== 'twine') throw new Error(t`The file could not be read as a Twine story.`);
      if (!reply.result.ok) throw new Error(reply.result.error.message);
      twine = reply.result.value;
      const first = twine.stories.find((story) => story.plan.container !== null);
      if (first === undefined) throw new Error(t`${{ file: fileName }} has no passage to import. A Twine story makes one knot for each passage.`);
      selectedKey = first.key;
    },
    dispose: () => host.dispose(),
    chips: () => {
      const all = stories();
      if (!twine?.archive) return [];
      return [
        {
          id: STORY_CHIP,
          label: t`Story`,
          value: selectedKey,
          options: all.map((story) => ({ value: story.key, label: story.title })),
        },
      ];
    },
    options: () => [],
    plan: (settings) => {
      const story = selectedStory(settings);
      if (story === undefined) return { blocks: [], markers: [], tree: [], counts: { words: 0, parts: 0, chapters: 0, scenes: 0, images: 0, comments: 0, footnotes: 0 }, losses: [], flags: [], refusal: t`The file holds no story.` };
      if (story.plan.container === null) return { blocks: [], markers: [], tree: [], counts: { words: 0, parts: 0, chapters: 0, scenes: 0, images: 0, comments: 0, footnotes: 0 }, losses: [], flags: [], refusal: t`The selected story has no passage to import.` };
      return containerPreview(story);
    },
    metadata: () => ({ title: selectedStory()?.title ?? '' }),
    scanExtra: () => {
      const story = selectedStory();
      if (story === undefined) return [];
      const coloured = Object.keys(story.tagColors).filter((tag) => !story.tags.includes(tag));
      return [
        ...story.tags.map((tag) => ({ label: t`story tag “${{ tag }}”`, text: tag })),
        ...coloured.map((tag) => ({ label: t`coloured passage tag “${{ tag }}”`, text: tag })),
      ];
    },
    report: () => {
      const story = selectedStory();
      if (story === undefined) return [];
      const lists = [
        { heading: '', label: t`What the import does`, lines: describeTweeReport(story.plan.report) },
        ...(story.plan.report.warnings.length === 0 ? [] : [{ heading: t`Warnings`, label: t`Warnings`, lines: story.plan.report.warnings }]),
      ];
      const skipped = [
        ...story.scripts.map((name) => t`Script “${{ name }}”`),
        ...story.styles.map((name) => t`Stylesheet “${{ name }}”`),
      ];
      if (skipped.length > 0) lists.push({ heading: t`Scripts and styles`, label: t`Scripts and styles skipped`, lines: skipped });
      return lists;
    },
    importLabel: (preview) => plural({ count: preview.counts.scenes }, { one: 'Import # knot', other: 'Import # knots' }),
    commit: (_plan, session) => {
      const story = selectedStory();
      if (story === undefined) return Promise.resolve({ ok: false, message: t`The file holds no story.` });
      return options.write(story, session);
    },
  };
}
