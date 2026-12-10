/**
 * **Import NovelCrafter…** through the shared preview (import-novelcrafter.md, issue #292): the NovelCrafter reader
 * (`@caotang/import-novelcrafter`) turns an export zip into codex entries and any manuscript Markdown over the Markdown
 * reader, and the splitter source shows them. Codex entries become preview rows the writer can confirm or fix; their
 * relations, custom fields and notes are kept in the research text. Nothing is written until Import, which commits one
 * `binder.importTree`.
 *
 * The reader runs in the preview's `'self'` Worker host (reader-host.ts). Loaded on first use by the Import NovelCrafter
 * action (ManuscriptImport.tsx), with the reader host and the splitter, so the first load carries neither.
 */
/* lingui-set comment="The NovelCrafter import. Interpolated values: file (the file's name), count (pictures), size (megabytes)" */

import { plural, t } from '@lingui/core/macro';
import { buildResearchPage, type NovelCrafterImport, type NovelCrafterError } from '@caotang/import-novelcrafter';

import { frontMatterFields } from './markdown-source.js';
import type { ImportPreviewSource, PreviewCodexRow, ScanExtra } from './model.js';
import type { FolderFiles, ReaderOpen } from './reader-protocol.js';
import { attachFrontMatter, documentParts, picturesOption, readerCache, replyValue } from './source-factory.js';
import { splitterPreviewSource } from './splitter-source.js';

export const NOVELCRAFTER_OPTIONS = { pictures: 'pictures' } as const;

/** Why the reader stopped, in words. */
export function novelcrafterErrorText(error: NovelCrafterError): string {
  switch (error.kind) {
    case 'empty':
      return t`It holds no codex entries and no manuscript.`;
    case 'archive':
      return error.message;
  }
}

/** Titles and file names are imported text too; the tree scan reads bodies, notes and synopses rather than titles. */
function novelcrafterScanExtra(read: NovelCrafterImport | null): ScanExtra[] {
  if (read === null) return [];
  const titles = [...new Set([read.title, ...Object.keys(read.frontMatter), ...read.codex.map((entry) => entry.name)])].filter((title) => title !== '');
  return titles.length === 0 ? [] : [{ label: t`Titles`, text: titles.join('\n') }];
}

/** A NovelCrafter export in the preview, read in the Worker. */
function makeNovelCrafterSource(fileName: string, open: ReaderOpen): ImportPreviewSource {
  const cache = readerCache({
    fileName,
    open,
    read: async (host, _settings, signal) => replyValue(await host.read({ kind: 'read', reader: 'novelcrafter' }, signal), 'novelcrafter', t`It is not a NovelCrafter import.`, novelcrafterErrorText),
  });
  const parts = documentParts(cache, NOVELCRAFTER_OPTIONS.pictures);
  const current = cache.current;

  const codexRows = (): PreviewCodexRow[] => {
    const read = current();
    if (read === null) return [];
    return read.codex.map((entry) => ({
      id: entry.path,
      name: entry.name,
      type: entry.type,
      ...(entry.aliases.length === 0 ? {} : { aliases: [...entry.aliases] }),
      ...(entry.keywords.length === 0 ? {} : { keywords: [...entry.keywords] }),
      description: entry.description.slice(0, 200),
      page: { title: entry.name, body: buildResearchPage(entry) },
    }));
  };

  const base = splitterPreviewSource({
    fileName,
    ...parts,
    readerOptions: () => picturesOption(NOVELCRAFTER_OPTIONS.pictures, parts.pictures()),
    scanExtra: () => novelcrafterScanExtra(current()),
    report: () => {
      const read = current();
      if (read === null) return [];
      const lists = [];
      // A manuscript picked beside the zip wins, so the export's own Markdown is named rather than dropped in silence.
      if (read.leftOut.length > 0) {
        lists.push({
          heading: t`Not in this import`,
          label: t`Left out for the manuscript you chose`,
          lines: read.leftOut.map((path) => t`${{ file: path }} — the export’s own text; the file you picked is the manuscript.`),
        });
      }
      if (read.unreadable.length > 0) {
        lists.push({
          heading: t`Not in this import`,
          label: t`What could not be read`,
          lines: read.unreadable.map((path) => t`${{ file: path }} could not be read, so that codex entry is not in the import.`),
        });
      }
      if (read.codex.length === 0) return lists;
      const kept: string[] = [];
      const relations = read.codex.reduce((sum, entry) => sum + entry.relations.length, 0);
      if (relations > 0) kept.push(plural(relations, { one: '# relation listed as a Connection', other: '# relations listed as Connections' }));
      const fields = read.codex.reduce((sum, entry) => sum + Object.keys(entry.fields).length, 0);
      if (fields > 0) kept.push(plural(fields, { one: '# custom field kept in the research text', other: '# custom fields kept in the research text' }));
      const withNotes = read.codex.filter((entry) => entry.notes.trim() !== '').length;
      if (withNotes > 0) kept.push(plural(withNotes, { one: '# entry’s notes kept as research notes', other: '# entries’ notes kept as research notes' }));
      const thumbnails = read.codex.filter((entry) => entry.thumbnail !== undefined).length;
      if (thumbnails > 0) kept.push(plural(thumbnails, { one: '# thumbnail kept as a picture', other: '# thumbnails kept as pictures' }));
      if (kept.length > 0) lists.push({ heading: t`NovelCrafter codex`, label: t`What the import kept`, lines: kept });
      const lost: string[] = [];
      const progressions = read.lost.progressions;
      if (progressions > 0) lost.push(plural(progressions, { one: '# progression stays in NovelCrafter', other: '# progressions stay in NovelCrafter' }));
      lost.push(t`Chats, snippets and prompts are not part of the export.`);
      lists.push({ heading: t`Not in this import`, label: t`What stays in NovelCrafter`, lines: lost });
      return lists;
    },
  });

  return {
    ...base,
    codexRows,
    fields: () => frontMatterFields(current()),
    plan: (settings, overrides) => {
      const plan = base.plan(settings, overrides);
      const read = current();
      if (read === null) return plan;
      if (read.document.blocks.length === 0) {
        return { ...plan, tree: [], counts: { ...plan.counts, chapters: 0 } };
      }
      return { ...plan, tree: attachFrontMatter(plan.tree, read) };
    },
    importLabel: (preview, settings) => {
      const fallback = t`Import`;
      return preview.tree.length === 0 ? fallback : base.importLabel?.(preview, settings) ?? fallback;
    },
  };
}

/** A NovelCrafter export folder the writer picked: its files' paths, sizes and bytes. */
export function novelcrafterFolderPreviewSource(fileName: string, files: FolderFiles): ImportPreviewSource {
  return makeNovelCrafterSource(fileName, { kind: 'open', reader: 'novelcrafter-folder', files });
}

/** A zipped NovelCrafter export (the codex, and the manuscript when it is there). */
export function novelcrafterZipPreviewSource(
  fileName: string,
  bytes: Uint8Array,
  manuscript?: { readonly path: string; readonly bytes: Uint8Array },
): ImportPreviewSource {
  return makeNovelCrafterSource(fileName, {
    kind: 'open',
    reader: 'novelcrafter-zip',
    bytes,
    ...(manuscript === undefined ? {} : { manuscript }),
  });
}
