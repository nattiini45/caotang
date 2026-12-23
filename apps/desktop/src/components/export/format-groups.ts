/**
 * Owns the export dialog's format catalogue: the FormatOption and FormatGroup shapes, the group
 * list with every format's label and help sentence, the preferred-format ordering and the
 * format-label lookup that sentences about a compile use. ExportDialog.tsx and the format picker
 * read it; it holds no state and touches no store.
 */
/* lingui-set comment="The export dialog. Interpolated values: name, title and file are the writer's own names; reason is a failure message; format is a file format name; counts are numbers grouped for the formatter locale." */

import { t } from '@lingui/core/macro';
import type { ExportFormat } from '@caotang/exporter';

export interface FormatOption {
  readonly format: ExportFormat;
  readonly label: string;
  readonly help: string;
}

/** One group of formats in the dialog's list, under its heading. */
export interface FormatGroup {
  readonly name: string;
  readonly formats: readonly FormatOption[];
}

/** The formats the exporter ships (exporter.md §3, §5 and media-track.md "one story, many outputs"), in two groups: the prose, then the media. */
export function formatGroups(comicSelected: boolean, preferred: readonly string[] = []): readonly FormatGroup[] {
  const first = (formats: readonly FormatOption[]): readonly FormatOption[] => {
    if (preferred.length === 0) return formats;
    const rank = (option: FormatOption): number => {
      const at = preferred.indexOf(option.format);
      return at === -1 ? preferred.length : at;
    };
    return [...formats].sort((a, b) => rank(a) - rank(b));
  };
  return [
  {
    name: t`Prose`,
    formats: first([
      { format: 'md', label: t`Markdown (.md)`, help: t`Plain Markdown, with a contents list after the title.` },
      { format: 'txt', label: t`Plain text (.txt)`, help: t`Chapter headings in capitals, scenes set apart by a line.` },
      { format: 'docx', label: t`Word (.docx)`, help: t`Styled headings, and a contents field Word can update.` },
      { format: 'epub', label: t`EPUB (.epub)`, help: t`A reading-system book, one file per chapter.` },
      { format: 'html', label: t`Web article (.html)`, help: t`One HTML file per document: the article with its publish date, canonical link and description from the Publishing inspector section.` },
      { format: 'rss', label: t`RSS feed (.rss.xml)`, help: t`One feed file for the selection: an item per published document. Needs the recipe's Site address (https).` },
      { format: 'atom', label: t`Atom feed (.atom.xml)`, help: t`One feed file for the selection: an entry per published document, with the article as its content. Needs the recipe's Site address (https).` },
      { format: 'prose-pdf', label: t`Prose PDF (.pdf)`, help: t`The manuscript paginated for print: double-spaced Courier on Letter or A4, chapter headings a third of the page down, the page number on every sheet after the first.` },
    ]),
  },
  {
    name: t`Media`,
    formats: [
      { format: 'fountain', label: t`Fountain (.fountain)`, help: t`The screenplay as plain Fountain text, for Beat or Highland.` },
      { format: 'fdx', label: t`Final Draft (.fdx)`, help: t`The screenplay in Final Draft’s XML.` },
      { format: 'pdf', label: t`Screenplay PDF (.pdf)`, help: t`The screenplay on US Letter or A4 pages in Courier Prime, Courier or Cousine, ready to print.` },
      { format: 'ink-json', label: t`Ink story (.ink.json)`, help: t`The dialogue compiled for a game engine that reads Ink. One file per story.` },
      { format: 'dialogue-csv', label: t`Dialogue table (.csv)`, help: t`Each spoken line with its id, speaker, text and locale, for translation or recording. A Yarn container gets a Yarn strings file.` },
      { format: 'shot-list-csv', label: t`Shot list (.csv)`, help: t`Each shot in order, with its size, angle, movement and duration.` },
      { format: 'dialogue-xlsx', label: t`Dialogue table (.xlsx)`, help: t`The dialogue table as a spreadsheet, for Excel, Numbers or LibreOffice.` },
      { format: 'shot-list-xlsx', label: t`Shot list (.xlsx)`, help: t`The shot list as a spreadsheet, with shot numbers and durations as numbers.` },
      {
        format: 'promptpack',
        label: t`Prompt pack (video)`,
        help: t`The JSON, Markdown and CSV packs for one video model, written together and downloaded as one zip.`,
      },
      {
        format: 'contact-sheet-pdf',
        label: t`Storyboard contact sheet (.pdf)`,
        help: t`Each shot as a card with its picture, number, camera details and action, with the animatic total on every page.`,
      },
      // Offered only while a comic book or one of its pages is selected: the compile takes exactly one book.
      ...(comicSelected
        ? [
            {
              format: 'comic-pdf' as const,
              label: t`Comic PDF (.pdf)`,
              help: t`One page per comic page, at its trim size plus bleed, with the pictures and the lettering in Comic Neue and Bangers.`,
            },
            {
              format: 'cbz' as const,
              label: t`Comic book archive (.cbz)`,
              help: t`One picture per comic page, 1988 px tall with the lettering drawn in, for a comic reader. Made in the app.`,
            },
            {
              format: 'comic-epub' as const,
              label: t`Comic EPUB (.epub)`,
              help: t`A fixed-layout EPUB with one picture per comic page and the balloon text kept as readable text, for an ebook reader. Made in the app.`,
            },
          ]
        : []),
      {
        format: 'podcast-rss',
        label: t`Podcast feed (.rss.xml)`,
        help: t`The show as an RSS feed Apple and the open directories read: an item per episode with its enclosure, duration and publish date. An episode with no hosted audio stays out and is named in the log.`,
      },
    ],
  },
  // The show's own exports (av-script.md §5): the reading exports, the VO script its episodes' speakable lines make for the booth, the captions and the chapters.
  {
    name: t`Show`,
    formats: [
      {
        format: 'show-notes',
        label: t`Show notes (.md)`,
        help: t`The show's description and the episode's segments with their timestamps — and the chapter lines for YouTube when its gates hold — to paste into an episode page.`,
      },
      {
        format: 'transcript-md',
        label: t`Transcript (.md)`,
        help: t`The spoken lines with each speaker's display name, segment by segment — no cues or timings — for reading or publishing.`,
      },
      {
        format: 'teleprompter',
        label: t`Teleprompter (.txt)`,
        help: t`The spoken lines only, wrapped to a set width with no labels or cues, to read off a teleprompter or a sheet.`,
      },
      { format: 'vo-script-csv', label: t`VO script (.csv)`, help: t`One row per speakable line — line id, segment, speaker, text, duration and whether it was declared — for a recording booth or a translation shop.` },
      { format: 'vo-script-xlsx', label: t`VO script (.xlsx)`, help: t`The same rows as a spreadsheet, with the durations as numbers, for Excel, Numbers or LibreOffice.` },
      {
        format: 'vtt',
        label: t`Captions (.vtt)`,
        help: t`WebVTT captions — one cue per spoken line, each speaker in a voice span — to drop on a narrated video or an audio post.`,
      },
      {
        format: 'chapters-json',
        label: t`Chapters (.json)`,
        help: t`The Podcasting 2.0 chapters document — start, title and end per segment — the file a feed’s podcast:chapters points at.`,
      },
    ],
  },
  // The coherence report (media-track.md, Review): the findings file and its run history, for reading outside Caotang.
  {
    name: t`Review`,
    formats: [
      { format: 'coherence-md', label: t`Coherence report (.md)`, help: t`The findings by fact, with their quotes and verdicts, and the run history.` },
      { format: 'coherence-json', label: t`Coherence report (.json)`, help: t`The findings and runs as the findings file holds them.` },
    ],
  },
  // The timeline's own exports (timeline.md §8): the scenes as a table, and the drawn axis as an image or a print PDF.
  {
    name: t`Timeline`,
    formats: [
      { format: 'timeline-csv', label: t`Timeline table (.csv)`, help: t`One row per scene — part, day, duration, mode, point of view, presence, dependencies, threads, open findings, picture ids and alt text — in canonical scene order.` },
      { format: 'timeline-xlsx', label: t`Timeline table (.xlsx)`, help: t`The same rows as a spreadsheet, with the reading index and the days as numbers.` },
      { format: 'timeline-svg', label: t`Timeline image (.svg)`, help: t`The timeline as a vector drawing, in the direction of the language you write in; above 2,000 scenes it shows chapters.` },
      { format: 'timeline-pdf', label: t`Timeline PDF (.pdf)`, help: t`The timeline on landscape pages you can print, one part per fresh page, with the day scale and a footer on every page.` },
    ],
  },
  ];
}

/** A format's name as the dialog's format list gives it, for a sentence about it: "Word (.docx)". */
export function formatLabelOf(format: ExportFormat): string {
  // Every format, the comic ones included, so a comic compile's sentence names its format too.
  for (const group of formatGroups(true)) {
    const found = group.formats.find((option) => option.format === format);
    if (found !== undefined) return found.label;
  }
  return format;
}
