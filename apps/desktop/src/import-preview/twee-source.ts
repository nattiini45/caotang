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
import { EMPTY_COUNTS, emptyPlan, inkBlocks, readerCache, replyValue } from './source-factory.js';

const STORY_CHIP = 'story';

function containerPreview(story: TwineStoryImport): PreviewPlan {
  const container = story.plan.container;
  const title = container?.title ?? story.title;
  const blocks: PreviewBlock[] = [];
  const markers: PreviewMarker[] = [];
  const words = inkBlocks(container?.body ?? '', (knot) => t`passage “${{ knot }}” becomes a knot`, blocks, markers);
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
    counts: { ...EMPTY_COUNTS, words, scenes: story.plan.report.passages },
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
  let selectedKey = '';
  const cache = readerCache({
    fileName,
    open: { kind: 'open', reader: 'twine', bytes, fileName },
    read: async (host, _settings, signal): Promise<TwineImport> => {
      const twine = replyValue(await host.read({ kind: 'read', reader: 'twine' }, signal), 'twine', t`The file could not be read as a Twine story.`, (error) => error.message);
      const first = twine.stories.find((story) => story.plan.container !== null);
      if (first === undefined) throw new Error(t`${{ file: fileName }} has no passage to import. A Twine story makes one knot for each passage.`);
      selectedKey = first.key;
      return twine;
    },
  });

  const stories = () => cache.current()?.stories ?? [];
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
    load: cache.lifecycle.load,
    dispose: cache.lifecycle.dispose,
    chips: () => {
      const all = stories();
      if (cache.current()?.archive !== true) return [];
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
      if (story === undefined) return emptyPlan({ refusal: t`The file holds no story.` });
      if (story.plan.container === null) return emptyPlan({ refusal: t`The selected story has no passage to import.` });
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
