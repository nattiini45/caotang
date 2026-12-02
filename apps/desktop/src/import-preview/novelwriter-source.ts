/**
 * The novelWriter import on the shared preview (#294): a project folder or zip is unpacked in the reader Worker, headings
 * become parts, chapters and scenes, note tags become codex rows, and references become scene declarations. Nothing is
 * written until Import, which commits one `binder.importTree`.
 */
/* lingui-set comment="The novelWriter import. Interpolated values: file (the file's name), title, value and count." */

import { plural, t } from '@lingui/core/macro';
import type { NovelWriterError, NovelWriterImport, NovelWriterLoss, NovelWriterScene } from '@caotang/import-novelwriter';

import type { ImportPreviewSource, PreviewBlock, PreviewCodexRow, PreviewNode, PreviewPlan, PreviewSettings, ScanExtra } from './model.js';
import { ReaderHost } from './reader-host.js';
import type { ReaderOpen } from './reader-protocol.js';

const ARCHIVE_OPTION = 'include-archive-trash';
const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;

export function novelWriterErrorText(error: NovelWriterError): string {
  switch (error.kind) {
    case 'not-novelwriter': return t`This folder or zip does not hold a novelWriter project. Choose the project folder, or a zip of it.`;
    case 'ambiguous-project': return t`This archive holds more than one nwProject.nwx file, so no project was chosen.`;
    case 'bad-xml': {
      const message = error.message;
      return t`This novelWriter project file could not be read: ${message}`;
    }
    case 'too-large': return t`This novelWriter project is too large to import.`;
    case 'empty': return t`This novelWriter project carries no scenes, notes or entries.`;
  }
}

export function novelWriterLossText(loss: NovelWriterLoss): string {
  const title = loss.title ?? '';
  const value = loss.value ?? '';
  const count = loss.count ?? 0;
  if (loss.subject === 'shortcode') {
    if (value === 'layout') return plural(count, { one: 'vertical-space or page-break shortcode that was left out', other: 'vertical-space or page-break shortcodes that were left out' });
    if (value === 'field') return plural(count, { one: 'word-count field shortcode that was left out', other: 'word-count field shortcodes that were left out' });
    return plural(count, { one: `${value} shortcode kept its words but not its formatting`, other: `${value} shortcodes kept their words but not their formatting` });
  }
  if (loss.subject === 'alignment') return plural(count, { one: 'alignment or indentation marker that kept its text but not its placement', other: 'alignment and indentation markers that kept their text but not their placement' });
  if (loss.subject === 'ignored-text') return t`“${title}” has ${count} ignored novelWriter lines; they stayed out.`;
  if (loss.subject === 'reference-notes') return t`“${title}” has ${count} ${value} references. They stay in its notes; Caotang has no matching declaration.`;
  if (loss.subject === 'footnote-reference') return plural(count, { one: 'footnote reference with no matching footnote comment was left out', other: 'footnote references with no matching footnote comment were left out' });
  if (loss.subject === 'duplicate-tag') return t`The tag “${value}” is defined more than once; references use the first note.`;
  if (loss.subject === 'truncated') return t`“${title}” is too long; text after ${value} characters is left out.`;
  if (loss.subject === 'unresolved-reference') return t`“${title}” references “${value}”, which no note tag defines.`;
  if (loss.subject === 'missing-document') return t`“${title}” names no readable UTF-8 document file, so it is empty.`;
  if (loss.subject === 'chapter-text') return t`Text under “${title}” is imported as a scene because Caotang folders hold no text.`;
  if (loss.subject === 'inactive') return t`“${title}” is inactive in novelWriter; it imports with its text because Caotang has no inactive document flag.`;
  if (loss.subject === 'unclassified-note') return t`“${title}” has no usable @tag, so it is a Research document instead of a codex entry.`;
  return loss.message ?? loss.code;
}

function pushBodyBlocks(body: string, blocks: PreviewBlock[]): void {
  for (const line of body.split('\n')) {
    if (line.trim() === '') continue;
    if (line.startsWith('#')) blocks.push({ kind: 'heading', text: line.replace(/^#+\s*/, '') });
    else blocks.push({ kind: 'para', text: line });
  }
}

/** A novelWriter zip or folder in the preview, read in the Worker. */
export function novelWriterPreviewSource(fileName: string, openReq: ReaderOpen): ImportPreviewSource {
  const host = new ReaderHost();
  let current: NovelWriterImport | null = null;
  let loaded = false;

  const sceneNode = (scene: NovelWriterScene, blocks: PreviewBlock[]): PreviewNode => {
    const start = blocks.length;
    pushBodyBlocks(scene.body, blocks);
    return {
      id: `nw-scene-${scene.id}`,
      role: 'scene',
      title: scene.title,
      startBlock: start,
      endBlock: blocks.length - 1,
      words: wordsIn(`${scene.synopsis} ${scene.body}`),
      ...(scene.synopsis === '' ? {} : { synopsis: scene.synopsis }),
      ...(scene.body === '' ? {} : { body: scene.body }),
      ...(scene.notes.length === 0 ? {} : { notes: scene.notes.join('\n\n') }),
      ...(scene.status === undefined && scene.label === undefined ? {} : { fields: { ...(scene.status === undefined ? {} : { Status: scene.status }), ...(scene.label === undefined ? {} : { Importance: scene.label }) } }),
      ...(scene.pov === undefined && scene.expectedPresent.length === 0 && scene.locations.length === 0 ? {} : { sceneMeta: {
        ...(scene.pov === undefined ? {} : { pov: scene.pov }),
        ...(scene.expectedPresent.length === 0 ? {} : { expectedPresent: [...scene.expectedPresent] }),
        ...(scene.locations.length === 0 ? {} : { locations: [...scene.locations] }),
      } }),
    };
  };

  const researchDocs = (settings: PreviewSettings): readonly { id: string; title: string; body: string }[] => {
    const read = current;
    if (read === null) return [];
    const skipped = settings.options[ARCHIVE_OPTION] === true ? read.skipped.map((doc) => ({ id: doc.id, title: doc.title, body: doc.body })) : [];
    return [...read.research, ...skipped];
  };

  const plan = (settings: PreviewSettings): PreviewPlan => {
    const blocks: PreviewBlock[] = [];
    const tree: PreviewNode[] = [];
    let scenes = 0;
    let chapters = 0;
    let parts = 0;
    let comments = 0;
    let footnotes = 0;
    const read = current;
    if (read !== null) {
      for (const [partIndex, part] of read.parts.entries()) {
        const chapterNodes = part.chapters.map((chapter) => {
          chapters += 1;
          const start = blocks.length;
          const children = chapter.scenes.map((scene) => {
            scenes += 1;
            comments += scene.notes.length;
            footnotes += scene.body.match(/^\[\^[^\]]+]:/gm)?.length ?? 0;
            return sceneNode(scene, blocks);
          });
          return {
            id: `nw-chapter-${chapter.id}`,
            role: 'chapter' as const,
            title: chapter.title,
            startBlock: start,
            endBlock: Math.max(start, blocks.length - 1),
            words: wordsIn(chapter.synopsis),
            ...(chapter.synopsis === '' ? {} : { synopsis: chapter.synopsis }),
            children,
          };
        });
        if (part.title === undefined) tree.push(...chapterNodes);
        else {
          parts += 1;
          tree.push({ id: `nw-part-${partIndex}`, role: 'part', title: part.title, startBlock: chapterNodes[0]?.startBlock ?? 0, endBlock: chapterNodes.at(-1)?.endBlock ?? 0, words: wordsIn(part.synopsis ?? ''), ...(part.synopsis === undefined || part.synopsis === '' ? {} : { synopsis: part.synopsis }), children: chapterNodes });
        }
      }
      for (const doc of researchDocs(settings)) {
        const start = blocks.length;
        pushBodyBlocks(doc.body, blocks);
        footnotes += doc.body.match(/^\[\^[^\]]+]:/gm)?.length ?? 0;
        tree.push({ id: `nw-note-${doc.id}`, role: 'back', title: doc.title, startBlock: start, endBlock: Math.max(start, blocks.length - 1), words: wordsIn(doc.body), body: doc.body, place: 'research' });
      }
    }
    return {
      blocks,
      markers: [],
      tree,
      counts: { words: blocks.reduce((sum, block) => sum + wordsIn(block.text), 0), parts, chapters, scenes, images: 0, comments, footnotes },
      losses: (read?.losses ?? []).map((loss) => ({ message: novelWriterLossText(loss), ...(loss.count === undefined ? {} : { count: loss.count }) })),
      flags: [],
    };
  };

  return {
    fileName,
    readOnly: true,
    title: t`Import “${{ file: fileName }}”`,
    intro: t`novelWriter structure comes from its headings; Archive and Trash stay out unless you choose them below.`,
    load: async (progress, signal) => {
      progress(t`Reading ${{ file: fileName }}…`);
      await host.open(openReq, signal);
      const reply = await host.read({ kind: 'read', reader: 'novelwriter' }, signal);
      if (reply.kind !== 'novelwriter') throw new Error(t`It is not a novelWriter import.`);
      if (!reply.result.ok) throw new Error(novelWriterErrorText(reply.result.error));
      current = reply.result.value;
      loaded = true;
    },
    prepared: () => loaded,
    dispose: () => host.dispose(),
    chips: () => [],
    options: () => {
      const skippedCount = current?.skipped.length ?? 0;
      return skippedCount > 0 ? [{ id: ARCHIVE_OPTION, label: plural(skippedCount, { one: 'Import Archive and Trash (# document)', other: 'Import Archive and Trash (# documents)' }), checked: false }] : [];
    },
    plan,
    fields: () => {
      const rows = (current?.parts ?? []).flatMap((part) => part.chapters.flatMap((chapter) => chapter.scenes));
      const fields = [];
      const statuses = rows.flatMap((scene) => scene.status === undefined ? [] : [scene.status]);
      if (statuses.length > 0) fields.push({ key: 'Status', count: statuses.length, samples: [...new Set(statuses)], suggested: 'status' as const });
      const labels = rows.flatMap((scene) => scene.label === undefined ? [] : [scene.label]);
      if (labels.length > 0) fields.push({ key: 'Importance', count: labels.length, samples: [...new Set(labels)], suggested: 'label' as const });
      return fields;
    },
    codexRows: (): PreviewCodexRow[] => (current?.codex ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      ...(row.aliases.length === 0 ? {} : { aliases: row.aliases }),
      ...(row.description === undefined ? {} : { description: row.description }),
      page: row.page,
      preferPage: true,
    })),
    metadata: () => ({ ...(current?.project.name === undefined || current.project.name === '' ? {} : { title: current.project.name }), ...(current?.project.author === undefined ? {} : { author: current.project.author }) }),
    scanExtra: (settings: PreviewSettings): ScanExtra[] => {
      const read = current;
      if (read === null) return [];
      const titles = [...read.parts.flatMap((part) => [part.title ?? '', ...part.chapters.flatMap((chapter) => [chapter.title, ...chapter.scenes.map((scene) => scene.title)])]), ...read.research.map((doc) => doc.title), ...(settings.options[ARCHIVE_OPTION] === true ? read.skipped.map((doc) => doc.title) : [])].filter((title) => title !== '');
      return titles.length === 0 ? [] : [{ label: t`Titles`, text: titles.join('\n') }];
    },
    report: (preview) => {
      const read = current;
      if (read === null) return [];
      const carried: string[] = [];
      const sceneCount = read.parts.reduce((sum, part) => sum + part.chapters.reduce((inner, chapter) => inner + chapter.scenes.length, 0), 0);
      if (sceneCount > 0) carried.push(plural(sceneCount, { one: '# scene', other: '# scenes' }));
      const codexCount = read.codex.length;
      if (codexCount > 0) carried.push(plural(codexCount, { one: '# tagged note is offered as a codex entry with its own page', other: '# tagged notes are offered as codex entries with their own pages' }));
      const researchCount = read.research.length;
      if (researchCount > 0) carried.push(plural(researchCount, { one: '# plot, timeline or other note became a Research document', other: '# plot, timeline and other notes became Research documents' }));
      const skippedCount = read.skipped.length;
      const researchNodes = preview.tree.filter((node) => node.place === 'research').length;
      const archiveChosen = researchNodes > researchCount;
      if (skippedCount > 0 && !archiveChosen) carried.push(plural(skippedCount, { one: '# Archive or Trash document stays out unless the option is chosen', other: '# Archive and Trash documents stay out unless the option is chosen' }));
      return [{ heading: t`novelWriter`, label: t`What the project carried`, lines: carried }];
    },
    importLabel: (preview) => {
      const count = preview.counts.scenes + preview.tree.filter((node) => node.place === 'research').length;
      return count === 0 ? t`Import` : plural(count, { one: 'Import # document', other: 'Import # documents' });
    },
  };
}
