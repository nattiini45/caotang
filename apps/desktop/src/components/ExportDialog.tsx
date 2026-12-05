/**
 * The export dialog — exporter.md §2 and §5, in a writer's terms: a recipe, a format, a scope, a compile.
 *
 * The compile is `export.compile` (the whole manuscript) or `export.compileSelection` (the item the binder has selected),
 * dispatched through the bus, so it is in the activity log, its undo removes the file (exporter.md §5), and it is one row of
 * the compile log. A recipe supplies the options a compile reads: the title page, the contents, the author, the character limit
 * for the dialogue table, and the scene numbers and continuation marks for the screenplay PDF. Those controls are saved to the recipe (`recipe.save`), so a change is undoable like any other, and
 * the compile names the recipe, for the whole manuscript or for the one item.
 *
 * Every format the exporter ships is offered, the book formats first and the media formats after. A compile that writes more
 * than one file (a prompt pack, or a story per container) is downloaded as one zip; a single file downloads as itself.
 */

import { isolate } from '@caotang/i18n';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import {
  COLOUR_EMOJI_HINT,
  COLOUR_EMOJI_LABEL,
  DEFAULT_TEMPLATE,
  EXPORT_MIME,
  colourEmojiDefault,
  recipesOf,
  type ExportCommandDigest,
  type ExportFormat,
  type ExportPreviewRequest,
  type ExportRecipe,
} from '@caotang/exporter';
import { loadComicPage } from '@caotang/comic';
import { loadZipEngine } from '@caotang/store';
import { CHAR_LIMIT_MAX, CITATION_STYLE_IDS, RECIPE_SCRIPT_FONTS, SCENE_NUMBER_OPTIONS, type CitationStyleId, type HtmlModeOption, type RecipeScriptFont, type SceneNumbersOption } from '@caotang/bus';

import { saveExportFile } from '../app/native-save.js';
import { exportCompileMachine, exportReadinessMachine, type CompileEvent, type CompileState } from '../app/export-dialog-model.js';
import {
  pictureControlsShownFor,
  pictureOptionsOf,
  shownPictureOptionsOf,
  withPictureMode,
  type PictureMode,
  type ShownPictureOptions,
} from '../app/export-picture-options.js';
import { comicBookOf, comicPageNodesOf } from '../media/comic-model.js';
import { narrowExportAllowed, narrowExportFormat } from '../app/narrow-model.js';
import { useProjectHall } from '../app/hall-model.js';
import { PACK_TEMPLATES } from '../media/prompt-pack-model.js';
import { recipeChoicesOf } from '../app/recipe-choices.js';
import type { ProjectSession } from '../app/session.js';
import { compileManuscript, compileSelection, explain, saveRecipe } from './actions.js';
import { ExportPreviewPanel, type PreviewState } from './ExportPreviewPanel.js';
import { holdsOf } from './export-preview-model.js';
import { OpenOnDesktop, useNarrow } from './narrow.js';
import { formatCount, ModernFold, useReport, useSession, type StatusMessage } from './shared.js';
import { Modal, useModalDialog } from './modal.js';
import { accessibleText } from '../i18n/accessible-text.js';


/* lingui-set comment="The export dialog. Interpolated values: name, title and file are the writer's own names; reason is a failure message; format is a file format name; counts are numbers grouped for the formatter locale." */
/** What the dialog compiles when the selection is a single item: its id and its title, for the scope's label. */
export interface ExportSelection {
  readonly id: string;
  readonly title: string;
}

interface FormatOption {
  readonly format: ExportFormat;
  readonly label: string;
  readonly help: string;
}

/** The formats the exporter ships (exporter.md §3, §5 and media-track.md "one story, many outputs"), in two groups: the prose, then the media. */
function formatGroups(comicSelected: boolean, preferred: readonly string[] = []): readonly { readonly name: string; readonly formats: readonly FormatOption[] }[] {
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
function formatLabelOf(format: ExportFormat): string {
  // Every format, the comic ones included, so a comic compile's sentence names its format too.
  for (const group of formatGroups(true)) {
    const found = group.formats.find((option) => option.format === format);
    if (found !== undefined) return found.label;
  }
  return format;
}

/** The recipe's options as the dialog shows them. An unset option shows the template's default. */
interface ShownOptions {
  readonly titlePage: boolean;
  readonly toc: boolean;
  readonly author: string;
  /** A heading for the contents list that overrides the project language's word; empty uses the project language's word (i18n.md §7.1). */
  readonly contentsLabel: string;
  /** The dialogue table's character limit; `undefined` is no limit (dialogue-narrative.md §4). */
  readonly charLimit: number | undefined;
  /** The screenplay PDF's scene numbers (screenplay.md §5.3). Off unless the recipe sets them. */
  readonly sceneNumbers: SceneNumbersOption;
  /** `(MORE)` and `(CONT'D)` where the screenplay PDF splits a speech. On unless the recipe turns it off. */
  readonly continued: boolean;
  /** The paper; `undefined` is each format's own: Letter for the screenplay PDF, A4 for the contact sheet (screenplay.md §5.3, storyboard.md §6). */
  readonly pageSize: PageSize | undefined;
  /** The screenplay PDF's Latin face; `undefined` is Courier Prime (screenplay.md §5.3). */
  readonly scriptFont: RecipeScriptFont | undefined;
  /** The contact sheet prints blank frames to draw on, not the pictures; off unless the recipe sets it (storyboard.md §6). */
  readonly paperFrames: boolean;
  /** The comic PDF's bleed: on unless the recipe turns it off (comics.md §5). */
  readonly bleed: boolean;
  /** The comic PDF's crop marks in the margin; off unless the recipe sets them. */
  readonly cropMarks: boolean;
  /** The timeline PDF draws each scene's pictures as thumbnails on its bar; off unless the recipe sets it (timeline.md §9.1). */
  readonly timelinePictures: boolean;
  /** The teleprompter's wrap width in characters; `undefined` is the compile's default (av-script.md §5). */
  readonly teleprompterWidth: number | undefined;
  /** The HTML article's options (web-publishing.md §3); the dialog has no controls for them, so they are preserved as the recipe holds them. */
  readonly frontMatter: boolean | undefined;
  readonly htmlMode: HtmlModeOption | undefined;
  readonly css: string | undefined;
  /** The feeds' site address (web-publishing.md §3): an rss/atom compile refuses without it. */
  readonly siteUrl: string | undefined;
  /** How the prose formats treat the pictures in the bodies: the mode, keeping their metadata, and the EPUB's WebP (pictures.md §4). */
  readonly pictures: ShownPictureOptions;
  /**
   * Colour emoji, as the recipe holds it: `undefined` is the format's default (off for the screenplay PDF, on for the contact sheet), and an
   * explicit value always wins (screenplay.md §5.3, storyboard.md §6).
   */
  readonly colourEmoji: boolean | undefined;
  /** Where the prose formats put a footnote's text; `footnote` is the default (exporter.md §3). */
  readonly notes: 'footnote' | 'endnote';
  /** The prose PDF's conformance profile; `undefined` is a plain PDF (exporter.md §3). */
  readonly pdfProfile: 'pdfa-2u' | undefined;
  /** The citation style the prose formats render the bodies' `[@key]` citations in; `undefined` leaves them as the writer wrote them (csl.md §14). */
  readonly citationStyle: CitationStyleId | undefined;
}

/** The picture modes, in the words the dialog shows. */
const PICTURE_MODE_LABELS: Readonly<Record<PictureMode, string>> = {
  get copy() {
    return t`Copy them into a folder beside the file`;
  },
  get link() {
    return t`Link to them in the project folder`;
  },
  get drop() {
    return t`Leave them out, and keep their text`;
  },
  get placeholder() {
    return t`Write a [Picture: caption] line in their place`;
  },
};

/** The scene-number choices, in the words the dialog shows. */
const SCENE_NUMBER_LABELS: Readonly<Record<SceneNumbersOption, string>> = {
  get off() {
    return t`Off`;
  },
  get left() {
    return t`Left margin`;
  },
  get right() {
    return t`Right margin`;
  },
  get both() {
    return t`Both margins`;
  },
};

/** The Latin faces, in the words the dialog shows. */
const SCRIPT_FONT_LABELS: Readonly<Record<RecipeScriptFont, string>> = {
  get 'courier-prime'() {
    return t`Courier Prime`;
  },
  get courier() {
    return t`Courier (the reader’s own)`;
  },
  get cousine() {
    return t`Cousine (like Courier New)`;
  },
};

/** The citation styles, in the words the dialog shows (csl.md §14). A style's own title is the style's name, not translated. */
const CITATION_STYLE_LABELS: Readonly<Record<CitationStyleId, string>> = {
  get apa() {
    return t`APA`;
  },
  get 'chicago-author-date'() {
    return t`Chicago, author and date in the text`;
  },
  get 'chicago-notes-bibliography'() {
    return t`Chicago, notes and a bibliography`;
  },
  get 'din-1505-2'() {
    return t`DIN 1505-2`;
  },
  get 'harvard-cite-them-right'() {
    return t`Harvard (Cite Them Right)`;
  },
  get oscola() {
    return t`OSCOLA`;
  },
};

/** The notes placements, in the words the dialog shows (exporter.md §3). */
const NOTES_LABELS: Readonly<Record<'footnote' | 'endnote', string>> = {
  get footnote() {
    return t`Under each page or chapter`;
  },
  get endnote() {
    return t`At the end of the book`;
  },
};

/** The screenplay PDF's options as recipe options. The defaults (off, on, Courier Prime) are left out, so a recipe saved without them stays as it was. */
function pdfOptionsOf(shown: ShownOptions): { sceneNumbers?: SceneNumbersOption; continued?: boolean; scriptFont?: RecipeScriptFont } {
  return {
    ...(shown.sceneNumbers === 'off' ? {} : { sceneNumbers: shown.sceneNumbers }),
    ...(shown.continued ? {} : { continued: false }),
    ...(shown.scriptFont === undefined || shown.scriptFont === 'courier-prime' ? {} : { scriptFont: shown.scriptFont }),
  };
}

/**
 * The Colour emoji checkbox, for the two formats that have it. It shows the recipe's value, or the format's default when the recipe
 * says nothing, and keeps an explicit value only when it differs from that default, so a recipe saved without it stays as it was (an
 * explicit "off" is kept for the contact sheet, whose default is on).
 */
function ColourEmojiControl({
  format,
  shown,
  onChange,
}: {
  format: 'pdf' | 'contact-sheet-pdf' | 'prose-pdf';
  shown: ShownOptions;
  onChange: (colourEmoji: boolean | undefined) => void;
}): ReactNode {
  const fallback = colourEmojiDefault(format);
  return (
    <>
      <label className="export-option">
        <input
          type="checkbox"
          checked={shown.colourEmoji ?? fallback}
          onChange={(event) => onChange(event.target.checked === fallback ? undefined : event.target.checked)}
        />
        <span className="export-option-label">{COLOUR_EMOJI_LABEL}</span>
      </label>
      <p className="export-note">{COLOUR_EMOJI_HINT[format]}</p>
    </>
  );
}

/** The papers the PDFs are drawn on. */
type PageSize = 'A4' | 'Letter';

/**
 * The vendor template a recipe names, or empty. A recipe's `templateId` is a layout template for every format but the prompt pack
 * (the seeded Manuscript recipe carries `default`), so it is a vendor only when it is one of the installed vendor templates.
 */
function vendorOf(recipe: ExportRecipe | undefined): string {
  const id = recipe?.templateId;
  return id !== undefined && PACK_TEMPLATES.some((template) => template.id === id) ? id : '';
}

function shownOptionsOf(recipe: ExportRecipe | undefined): ShownOptions {
  return {
    titlePage: recipe?.options?.titlePage ?? DEFAULT_TEMPLATE.titlePage,
    toc: recipe?.options?.toc ?? DEFAULT_TEMPLATE.toc,
    author: recipe?.options?.author ?? '',
    contentsLabel: recipe?.options?.contentsLabel ?? '',
    charLimit: recipe?.options?.charLimit,
    pageSize: recipe?.options?.pageSize,
    scriptFont: recipe?.options?.scriptFont,
    paperFrames: recipe?.options?.paperFrames ?? false,
    bleed: recipe?.options?.bleed ?? true,
    cropMarks: recipe?.options?.cropMarks ?? false,
    timelinePictures: recipe?.options?.timelinePictures ?? false,
    teleprompterWidth: recipe?.options?.teleprompterWidth,
    frontMatter: recipe?.options?.frontMatter,
    htmlMode: recipe?.options?.htmlMode,
    css: recipe?.options?.css,
    siteUrl: recipe?.options?.siteUrl,
    colourEmoji: recipe?.options?.colourEmoji,
    sceneNumbers: recipe?.options?.sceneNumbers ?? 'off',
    continued: recipe?.options?.continued ?? true,
    pictures: shownPictureOptionsOf(recipe?.options),
    notes: recipe?.options?.notes ?? 'footnote',
    pdfProfile: recipe?.options?.pdfProfile,
    citationStyle: recipe?.options?.citationStyle,
  };
}

export function ExportDialog({
  session,
  selection,
  onClose,
}: {
  session: ProjectSession;
  selection: ExportSelection | null;
  onClose: () => void;
}): ReactNode {
  useLingui();
  const report = useReport();
  const dialog = useRef<HTMLDialogElement>(null);
  const recipes = recipeChoicesOf(recipesOf(session.state));
  const [recipeName, setRecipeName] = useState<string | null>(recipes[0]?.name ?? null);
  const recipe = recipes.find((candidate) => candidate.name === recipeName);
  const [chosenFormat, setFormat] = useState<ExportFormat>(recipe?.format ?? 'docx');
  // A narrow window compiles Markdown and plain text; the rest say "Open on desktop" (ui-modules §1). Derived, so a rotation to a wide
  // window gives the writer's own choice back.
  const narrow = useNarrow();
  const format = narrow ? narrowExportFormat(chosenFormat) : chosenFormat;
  // The vendor template a prompt pack is written for. Empty until chosen, and a compile of the pack without one is refused.
  const [vendor, setVendor] = useState(vendorOf(recipe));
  // The whole manuscript unless the writer chooses a part: a selection is a choice to make, not a default.
  const [scope, setScope] = useState<'manuscript' | 'selection'>('manuscript');
  const [newName, setNewName] = useState('');
  const [compileState, setCompileState] = useState<CompileState>({ kind: 'idle' });
  const compileRef = useRef(compileState);
  const moveCompile = (event: CompileEvent): void => {
    compileRef.current = exportCompileMachine.step(compileRef.current, event);
    setCompileState(compileRef.current);
  };
  const busy = compileState.kind === 'running';
  // What the dialog says about its own work: a refusal, a failed save, or a recipe saved. It is shown inside the dialog, beside Compile,
  // because the status line sits under the dialog and the writer is reading the dialog. A finished compile is said on the status line.
  const [notice, storeNotice] = useState<(StatusMessage & { readonly hookRequest?: string }) | null>(null);
  const setNotice = (next: (StatusMessage & { readonly hookRequest?: string }) | null): void => {
    if (compileRef.current.kind !== 'running') moveCompile({ type: 'reset' });
    storeNotice(next);
  };
  const shown = shownOptionsOf(recipe);
  // A comic compile takes one book, so the format is offered while a comic or one of its pages is the selected item.
  const comicSelected = selection !== null && comicBookOf(session.state.manifest.tree, selection.id) !== undefined;
  // What the compile and the Preview both ask for, so the Preview is of the compile that Compile makes. A part compiles with the recipe's
  // options too. The pack's vendor is sent on the command, never read from the recipe: a recipe's templateId may be a layout template.
  // With none chosen the recipe is left off too, so the refusal is the bus's one about the vendor and not about the layout id.
  const partId = scope === 'selection' && selection !== null ? selection.id : null;
  const pack = format === 'promptpack';
  const templateId = pack && vendor !== '' ? vendor : undefined;
  const recipeFor = pack && vendor === '' ? undefined : recipe?.name;
  const requestKey = JSON.stringify({ format, scope, selection: selection?.id, recipe, vendor });
  const activeNotice = compileState.kind === 'failed' ? { ...compileState.failure, tone: 'error' as const } : notice;
  const currentNotice = activeNotice?.hookRequest === undefined || activeNotice.hookRequest === requestKey ? activeNotice : null;

  // The Preview waits for the same readiness a compile does (the Ink compiler, the image listing), so a media format's gates are the compile's.
  const [readiness, moveReadiness] = useReducer(exportReadinessMachine.step, { kind: 'waiting', request: 0 });
  const readinessRequest = useRef(0);
  const live = useRef(true);
  const ensureReady = useCallback(async (): Promise<void> => {
    const request = ++readinessRequest.current;
    moveReadiness({ type: 'check', request });
    try {
      await session.exportsReady();
      if (live.current) moveReadiness({ type: 'ready', request });
    } catch (error) {
      if (live.current) moveReadiness({ type: 'failed', request, message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }, [session]);
  useEffect(() => {
    live.current = true;
    void ensureReady().catch(() => {});
    return () => {
      live.current = false;
    };
  }, [ensureReady]);
  // A recipe saved, a format, scope or vendor chosen, or any change to the project, makes another Draft. Making one is a read of the project.
  const version = useSession(session);
  const preview = useMemo((): PreviewState => {
    // The project is the session's, read in place, so the Draft is made again whenever the session has committed something.
    void version;
    if (readiness.kind === 'failed') return { kind: 'failed', message: readiness.message };
    if (readiness.kind === 'waiting') return { kind: 'waiting' };
    if (pack && vendor === '') return { kind: 'needs-vendor' };
    try {
      return {
        kind: 'ready',
        preview: session.previewExport({
          selection: partId === null ? { kind: 'manuscript' } : { kind: 'nodes', includeRootIds: [partId] },
          format,
          ...(recipeFor === undefined ? {} : { recipeName: recipeFor }),
          ...(templateId === undefined ? {} : { templateId }),
        }),
      };
    } catch (error) {
      return { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
  }, [session, readiness, version, format, pack, vendor, recipeFor, templateId, partId]);
  // The same request, for the Proof, which is made in its own view (ExportProofView) when the writer asks for it.
  const proofRequest: ExportPreviewRequest = {
    selection: partId === null ? { kind: 'manuscript' } : { kind: 'nodes', includeRootIds: [partId] },
    format,
    ...(recipeFor === undefined ? {} : { recipeName: recipeFor }),
    ...(templateId === undefined ? {} : { templateId }),
  };

  useModalDialog(dialog);

  /** Saves the recipe's options (`recipe.save`), keeping its selection and format. A refusal is said in the dialog. */
  const saveOptions = (next: ShownOptions): void => {
    if (recipe === undefined) return;
    const author = next.author.trim();
    const contentsLabel = next.contentsLabel.trim();
    const outcome = saveRecipe(session, {
      name: recipe.name,
      includeRootIds: [...recipe.includeRootIds],
      format: recipe.format,
      ...(recipe.templateId === undefined ? {} : { templateId: recipe.templateId }),
      options: {
        titlePage: next.titlePage,
        toc: next.toc,
        ...(author === '' ? {} : { author }),
        ...(contentsLabel === '' ? {} : { contentsLabel }),
        ...(next.charLimit === undefined ? {} : { charLimit: next.charLimit }),
        ...pdfOptionsOf(next),
        ...(next.pageSize === undefined ? {} : { pageSize: next.pageSize }),
        ...(next.paperFrames ? { paperFrames: true } : {}),
        ...(next.bleed ? {} : { bleed: false }),
        ...(next.cropMarks ? { cropMarks: true } : {}),
        ...(next.timelinePictures ? { timelinePictures: true } : {}),
        ...(next.teleprompterWidth === undefined ? {} : { teleprompterWidth: next.teleprompterWidth }),
        ...(next.frontMatter === undefined ? {} : { frontMatter: next.frontMatter }),
        ...(next.htmlMode === undefined ? {} : { htmlMode: next.htmlMode }),
        ...(next.css === undefined ? {} : { css: next.css }),
        ...(next.siteUrl === undefined || next.siteUrl === '' ? {} : { siteUrl: next.siteUrl }),
        ...pictureOptionsOf(next.pictures),
        ...(next.colourEmoji === undefined ? {} : { colourEmoji: next.colourEmoji }),
        ...(next.notes === 'footnote' ? {} : { notes: next.notes }),
        ...(next.pdfProfile === undefined ? {} : { pdfProfile: next.pdfProfile }),
        ...(next.citationStyle === undefined ? {} : { citationStyle: next.citationStyle }),
      },
    });
    if (outcome.ok) setNotice(null);
    else setNotice({ text: explain(outcome.error), tone: 'error' });
  };

  /** Saves the current settings as a new recipe, and selects it. */
  const saveAsNew = (): void => {
    const name = newName.trim();
    if (name === '') {
      setNotice({ text: t`Name the recipe first.`, tone: 'error' });
      return;
    }
    if (format === 'promptpack' && vendor === '') {
      setNotice({ text: t`Choose a vendor template first: a prompt pack recipe is written for one.`, tone: 'error' });
      return;
    }
    const author = shown.author.trim();
    const contentsLabel = shown.contentsLabel.trim();
    const outcome = saveRecipe(session, {
      name,
      includeRootIds: ['manuscript'],
      format,
      ...(format === 'promptpack' ? { templateId: vendor } : {}),
      options: {
        titlePage: shown.titlePage,
        toc: shown.toc,
        ...(author === '' ? {} : { author }),
        ...(contentsLabel === '' ? {} : { contentsLabel }),
        ...(shown.charLimit === undefined ? {} : { charLimit: shown.charLimit }),
        ...pdfOptionsOf(shown),
        ...(shown.pageSize === undefined ? {} : { pageSize: shown.pageSize }),
        ...(shown.paperFrames ? { paperFrames: true } : {}),
        ...(shown.bleed ? {} : { bleed: false }),
        ...(shown.cropMarks ? { cropMarks: true } : {}),
        ...(shown.timelinePictures ? { timelinePictures: true } : {}),
        ...(shown.teleprompterWidth === undefined ? {} : { teleprompterWidth: shown.teleprompterWidth }),
        ...(shown.frontMatter === undefined ? {} : { frontMatter: shown.frontMatter }),
        ...(shown.htmlMode === undefined ? {} : { htmlMode: shown.htmlMode }),
        ...(shown.css === undefined ? {} : { css: shown.css }),
        ...(shown.siteUrl === undefined || shown.siteUrl === '' ? {} : { siteUrl: shown.siteUrl }),
        ...pictureOptionsOf(shown.pictures),
        ...(shown.colourEmoji === undefined ? {} : { colourEmoji: shown.colourEmoji }),
        ...(shown.notes === 'footnote' ? {} : { notes: shown.notes }),
        ...(shown.pdfProfile === undefined ? {} : { pdfProfile: shown.pdfProfile }),
        ...(shown.citationStyle === undefined ? {} : { citationStyle: shown.citationStyle }),
      },
    });
    if (outcome.ok) {
      setRecipeName(name);
      setNewName('');
      setNotice({ text: t`Saved the recipe “${{ name: isolate(name) }}”.`, tone: 'info' });
    } else {
      setNotice({ text: explain(outcome.error), tone: 'error' });
    }
  };

  const compile = async (compileAnyway = false): Promise<void> => {
    if (compileRef.current.kind === 'running') return;
    const override = compileAnyway && currentNotice?.hookRequest === requestKey;
    moveCompile({ type: 'start' });
    setNotice(null);
    try {
      await ensureReady();
      if (!live.current) return;
      // A comic compile counts its panels for the status line; the selection is the book or page it compiles.
      const comicPanels = partId !== null ? comicPanelCountOf(session, partId) : undefined;
      const outcome = partId !== null
        ? compileSelection(session, [partId], format, recipeFor, templateId, override)
        : compileManuscript(session, format, recipeFor, templateId, override);
      if (!outcome.ok) {
        // A refusal keeps the dialog open, so the reason is said here, next to Compile, and not on the status line under the dialog.
        moveCompile({ type: 'failed', failure: { text: explain(outcome.error), ...(outcome.error.details?.['hookBlocked'] === true ? { hookRequest: requestKey } : {}) } });
        return;
      }
      const digest = outcome.value.result as ExportCommandDigest;
      const job = await session.exportJobSettled(digest.jobId);
      if (!live.current) return;
      if (job.state.kind === 'failed') {
        moveCompile({ type: 'failed', failure: { text: t`The ${format} file could not be made: ${{ reason: job.state.failures.map((failure) => failure.message).join('; ') }}` } });
        return;
      }
      if (job.state.kind !== 'written') throw new Error(`Export job ${job.id} has not settled.`);
      const paths = job.state.outputs;
      const files: { name: string; bytes: Uint8Array }[] = [];
      for (const path of paths) {
        const bytes = await session.readExport(path);
        if (!live.current) return;
        if (bytes === null) {
          moveCompile({ type: 'failed', failure: { text: t`The ${format} file was not found after it was made.` } });
          return;
        }
        files.push({ name: fileName(path), bytes });
      }
      // One file goes where the writer chooses: the shell's own Save dialog on the desktop, the browser's download on the web
      // (desktop.md §Native save). Cancelling writes nothing and leaves the dialog open, so the made export is not lost to a
      // click that only meant "not here".
      const [only] = files;
      const target = files.length === 1 && only !== undefined
        ? { bytes: only.bytes, name: only.name, mime: EXPORT_MIME[format] }
        : {
            bytes: await zipFiles(files),
            name: `${zipStem(recipe?.name ?? session.state.manifest.project.name)}.zip`,
            mime: 'application/zip',
          };
      if (!live.current) return;
      const saved = await saveExportFile(target.bytes, target.name, target.mime);
      if (!live.current) return;
      if (saved === 'cancelled') {
        moveCompile({ type: 'reset' });
        setNotice({ text: t`Nothing was saved.`, tone: 'info' });
        return;
      }
      if (saved === 'unavailable') {
        moveCompile({ type: 'failed', failure: { text: t`Caotang could not write the file you chose. Compile again and choose another place.` } });
        return;
      }
      report({ text: exportedSentence(digest, session.exportsToFolder(), comicPanels), tone: 'info' });
      moveCompile({ type: 'succeeded' });
      onClose();
    } catch (error) {
      if (live.current) moveCompile({ type: 'failed', failure: { text: t`The export could not be made: ${{ reason: error instanceof Error ? error.message : String(error) }}` } });
    }
  };

  // The recipe's options apply to a whole manuscript and to a single item alike, so they are on whenever a recipe is chosen.
  const optionsEnabled = recipe !== undefined;
  // Only the formats that place pictures ask about them; the rest of the picture options keep what the recipe stored.
  const pictureControls = pictureControlsShownFor(format, shown.pictures.pictures);
  const hall = useProjectHall(session.state.manifest.hall?.id, session.state.manifest.project.language ?? 'en');
  const offered = formatGroups(comicSelected, hall?.prominence.compileFormats ?? []);
  const groups = narrow
    ? offered.map((group) => ({ ...group, formats: group.formats.filter((option) => narrowExportAllowed(option.format)) })).filter(
        (group) => group.formats.length > 0,
      )
    : offered;

  const selectionLabel = selection === null ? t`The selected item (select one in the binder)` : t`Only “${{ title: isolate(selection.title) }}”`;
  const close = (): void => {
    if (compileRef.current.kind !== 'running') onClose();
  };
  return (
    <Modal
      ref={dialog}
      className="export-dialog"
      aria-labelledby="export-title"
      data-state={compileState.kind}
      data-preview-state={readiness.kind}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="export-body">
        <h2 id="export-title"><Trans>Export</Trans></h2>

        <label className="export-field">
          <span className="field-label"><Trans>Recipe</Trans></span>
          <select
            value={recipeName ?? ''}
            disabled={recipes.length === 0}
            onChange={(event) => {
              const next = recipes.find((candidate) => candidate.name === event.target.value);
              setRecipeName(event.target.value);
              if (next !== undefined) {
                setFormat(next.format);
                setVendor(vendorOf(next));
              }
              // A refusal was about the compile as it was set; another recipe is another compile.
              setNotice(null);
            }}
          >
            {recipes.length === 0 ? <option value=""><Trans>No recipes saved</Trans></option> : null}
            {recipes.map((candidate) => (
              <option key={candidate.name} value={candidate.name}>
                {candidate.name}
              </option>
            ))}
          </select>
        </label>

        {groups.map((group) => (
          <fieldset key={group.name} className="export-group">
            <legend className="field-label">{group.name}</legend>
            {group.formats.map((option) => (
              <label key={option.format} className={`export-option${format === option.format ? ' is-chosen' : ''}`}>
                <input
                  type="radio"
                  name="export-format"
                  value={option.format}
                  checked={format === option.format}
                  onChange={() => {
                    setFormat(option.format);
                    // The comic formats are the selected book's, never the whole manuscript's.
                    if ((option.format === 'comic-pdf' || option.format === 'cbz' || option.format === 'comic-epub') && selection !== null) setScope('selection');
                    setNotice(null);
                  }}
                />
                <span>
                  <span className="export-option-label">{option.label}</span>
                  <span className="export-option-help">{option.help}</span>
                </span>
              </label>
            ))}
          </fieldset>
        ))}
        {narrow ? <OpenOnDesktop feature="exports" /> : null}

        {format === 'promptpack' ? (
          <label className="export-field">
            <span className="field-label"><Trans>Vendor template</Trans></span>
            <select
              value={vendor}
              onChange={(event) => {
                setVendor(event.target.value);
                setNotice(null);
              }}
            >
              <option value=""><Trans>Choose a vendor template</Trans></option>
              {PACK_TEMPLATES.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.displayName}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <fieldset className="export-group">
          <legend className="field-label"><Trans>What to export</Trans></legend>
          <label className="export-option">
            <input
              type="radio"
              name="export-scope"
              value="manuscript"
              checked={scope === 'manuscript'}
              onChange={() => { setScope('manuscript'); setNotice(null); }}
            />
            <span className="export-option-label"><Trans>The whole manuscript</Trans></span>
          </label>
          <label className={`export-option${selection === null ? ' is-disabled' : ''}`}>
            <input
              type="radio"
              name="export-scope"
              value="selection"
              aria-label={accessibleText(selectionLabel)}
              disabled={selection === null}
              checked={scope === 'selection' && selection !== null}
              onChange={() => { setScope('selection'); setNotice(null); }}
            />
            <span className="export-option-label">
              {selectionLabel}
            </span>
          </label>
        </fieldset>

        {/* Modern (#363): the recipe's settings and "Save as recipe" fold under one line, so the Preview is near the formats. */}
        <ModernFold label={t`Settings for this recipe`} className="export-recipe">
          <fieldset className="export-group" disabled={!optionsEnabled}>
            <legend className="field-label"><Trans>Settings for this recipe</Trans></legend>
            <label className="export-option">
              <input
                type="checkbox"
                checked={shown.titlePage}
                onChange={(event) => saveOptions({ ...shown, titlePage: event.target.checked })}
              />
              <span className="export-option-label"><Trans>Title page</Trans></span>
            </label>
            <label className="export-option">
              <input type="checkbox" checked={shown.toc} onChange={(event) => saveOptions({ ...shown, toc: event.target.checked })} />
              <span className="export-option-label"><Trans>Contents list</Trans></span>
            </label>
            {/* Each field is keyed by the recipe, so it starts again from that recipe's value when the recipe changes. The two are
                siblings, so each key also names its field: one key for both is React's duplicate-key warning. */}
            <AuthorField
              key={`author:${recipe?.name ?? ''}`}
              value={shown.author}
              onSave={(author) => saveOptions({ ...shown, author })}
            />
            {shown.toc && (format === 'md' || format === 'docx' || format === 'epub') ? (
              <ContentsLabelField
                key={`contents:${recipe?.name ?? ''}`}
                value={shown.contentsLabel}
                onSave={(contentsLabel) => saveOptions({ ...shown, contentsLabel })}
              />
            ) : null}
            {pictureControls === undefined ? null : (
              <>
                {pictureControls.mode === undefined ? null : (
                  <label className="export-field">
                    <span className="export-option-label"><Trans>Pictures in the text</Trans></span>
                    <select
                      value={pictureControls.mode}
                      onChange={(event) =>
                        saveOptions({ ...shown, pictures: withPictureMode(shown.pictures, format, event.target.value as PictureMode) })
                      }
                    >
                      {pictureControls.modes.map((mode) => (
                        <option key={mode} value={mode}>
                          {PICTURE_MODE_LABELS[mode]}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {pictureControls.linkNote ? (
                  <p className="export-option-help">
                    <Trans>The links point into the project folder, so they break if the exported file is moved away from it.</Trans>
                  </p>
                ) : null}
                {pictureControls.keepMetadata ? (
                  <label className="export-option">
                    <input
                      type="checkbox"
                      checked={shown.pictures.keepPictureMetadata}
                      onChange={(event) => saveOptions({ ...shown, pictures: { ...shown.pictures, keepPictureMetadata: event.target.checked } })}
                    />
                    <span className="export-option-label"><Trans>Keep the pictures’ private details, such as where they were taken</Trans></span>
                  </label>
                ) : null}
                {pictureControls.keepWebp ? (
                  <label className="export-option">
                    <input
                      type="checkbox"
                      checked={shown.pictures.epubKeepWebp}
                      onChange={(event) => saveOptions({ ...shown, pictures: { ...shown.pictures, epubKeepWebp: event.target.checked } })}
                    />
                    <span className="export-option-label"><Trans>Keep WebP pictures as they are (for Apple Books; other readers may show them blank)</Trans></span>
                  </label>
                ) : null}
              </>
            )}
            {format === 'docx' || format === 'epub' || format === 'txt' || format === 'prose-pdf' ? (
              <label className="export-field">
                <span className="export-option-label"><Trans>Footnotes</Trans></span>
                <select
                  value={shown.notes}
                  onChange={(event) => saveOptions({ ...shown, notes: event.target.value === 'endnote' ? 'endnote' : 'footnote' })}
                >
                  {(['footnote', 'endnote'] as const).map((option) => (
                    <option key={option} value={option}>
                      {NOTES_LABELS[option]}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {format === 'md' || format === 'docx' || format === 'epub' || format === 'txt' || format === 'prose-pdf' ? (
              <label className="export-field">
                <span className="export-option-label"><Trans>Citations and bibliography</Trans></span>
                <select
                  value={shown.citationStyle ?? ''}
                  onChange={(event) => {
                    const picked = event.target.value;
                    const style = CITATION_STYLE_IDS.find((id) => id === picked);
                    saveOptions({ ...shown, citationStyle: style });
                  }}
                >
                  <option value="">{t`Leave [@key] as written`}</option>
                  {CITATION_STYLE_IDS.map((id) => (
                    <option key={id} value={id}>
                      {CITATION_STYLE_LABELS[id]}
                    </option>
                  ))}
                </select>
                <p className="export-option-help">
                  <Trans>A body's [@key] becomes a citation in the style you pick, and the works it cites are listed under a bibliography at the end. A key that names no source entry is named in the compile log.</Trans>
                </p>
              </label>
            ) : null}
            {format === 'dialogue-csv' || format === 'dialogue-xlsx' ? (
              <CharLimitField
                key={`limit:${recipe?.name ?? ''}`}
                value={shown.charLimit}
                onSave={(charLimit) => saveOptions({ ...shown, charLimit })}
                onInvalid={(text) => setNotice({ text, tone: 'error' })}
              />
            ) : null}
            {format === 'teleprompter' ? (
              <TeleprompterWidthField
                key={`telewidth:${recipe?.name ?? ''}`}
                value={shown.teleprompterWidth}
                onSave={(teleprompterWidth) => saveOptions({ ...shown, teleprompterWidth })}
                onInvalid={(text) => setNotice({ text, tone: 'error' })}
              />
            ) : null}
            {format === 'rss' || format === 'atom' ? (
              <>
                <SiteUrlField
                  key={`siteurl:${recipe?.name ?? ''}`}
                  value={shown.siteUrl}
                  onSave={(siteUrl) => saveOptions({ ...shown, siteUrl })}
                  onInvalid={(text) => setNotice({ text, tone: 'error' })}
                />
                <p className="export-option-help">
                  <Trans>The feed&apos;s address — where the site serves it. A compile refuses without it.</Trans>
                </p>
              </>
            ) : null}
            {format === 'pdf' || format === 'fdx' ? (
              <label className="export-field">
                <span className="export-option-label"><Trans>Paper size</Trans></span>
                {/* Letter is the screenplay's own paper, so choosing it leaves the option out of the recipe. */}
                <select
                  value={shown.pageSize ?? 'Letter'}
                  onChange={(event) => saveOptions({ ...shown, pageSize: event.target.value === 'A4' ? 'A4' : undefined })}
                >
                  <option value="Letter"><Trans>US Letter</Trans></option>
                  <option value="A4"><Trans>A4</Trans></option>
                </select>
              </label>
            ) : null}
            {format === 'pdf' ? (
              <>
                <label className="export-field">
                  <span className="export-option-label"><Trans>Scene numbers</Trans></span>
                  <select
                    value={shown.sceneNumbers}
                    onChange={(event) => saveOptions({ ...shown, sceneNumbers: event.target.value as SceneNumbersOption })}
                  >
                    {SCENE_NUMBER_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {SCENE_NUMBER_LABELS[option]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="export-field">
                  <span className="export-option-label"><Trans>Font</Trans></span>
                  <select
                    value={shown.scriptFont ?? 'courier-prime'}
                    onChange={(event) => saveOptions({ ...shown, scriptFont: event.target.value as RecipeScriptFont })}
                  >
                    {RECIPE_SCRIPT_FONTS.map((option) => (
                      <option key={option} value={option}>
                        {SCRIPT_FONT_LABELS[option]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="export-option">
                  <input
                    type="checkbox"
                    checked={shown.continued}
                    onChange={(event) => saveOptions({ ...shown, continued: event.target.checked })}
                  />
                  <span className="export-option-label"><Trans>(MORE) and (CONT’D) where a speech crosses a page</Trans></span>
                </label>
                <ColourEmojiControl format="pdf" shown={shown} onChange={(colourEmoji) => saveOptions({ ...shown, colourEmoji })} />
              </>
            ) : null}
            {format === 'prose-pdf' ? (
              <>
                <label className="export-field">
                  <span className="export-option-label"><Trans>Paper size</Trans></span>
                  {/* Letter is the prose PDF's own paper, so choosing it leaves the option out of the recipe. */}
                  <select
                    value={shown.pageSize ?? 'Letter'}
                    onChange={(event) => saveOptions({ ...shown, pageSize: event.target.value === 'A4' ? 'A4' : undefined })}
                  >
                    <option value="Letter"><Trans>US Letter</Trans></option>
                    <option value="A4"><Trans>A4</Trans></option>
                  </select>
                </label>
                <label className="export-field">
                  <span className="export-option-label"><Trans>Font</Trans></span>
                  <select
                    value={shown.scriptFont ?? 'courier-prime'}
                    onChange={(event) => saveOptions({ ...shown, scriptFont: event.target.value as RecipeScriptFont })}
                  >
                    {RECIPE_SCRIPT_FONTS.map((option) => (
                      <option key={option} value={option}>
                        {SCRIPT_FONT_LABELS[option]}
                      </option>
                    ))}
                  </select>
                </label>
                <ColourEmojiControl format="prose-pdf" shown={shown} onChange={(colourEmoji) => saveOptions({ ...shown, colourEmoji })} />
                <label className="export-field">
                  <span className="export-option-label"><Trans>Profile</Trans></span>
                  <select
                    value={shown.pdfProfile ?? 'plain'}
                    onChange={(event) => saveOptions({ ...shown, pdfProfile: event.target.value === 'pdfa-2u' ? 'pdfa-2u' : undefined })}
                  >
                    <option value="plain"><Trans>A plain PDF</Trans></option>
                    <option value="pdfa-2u"><Trans>PDF/A-2u, for filing and archives</Trans></option>
                  </select>
                </label>
              </>
            ) : null}
            {format === 'comic-pdf' ? (
              <>
                <label className="export-option">
                  <input type="checkbox" checked={shown.bleed} onChange={(event) => saveOptions({ ...shown, bleed: event.target.checked })} />
                  <span className="export-option-label"><Trans>Bleed: extend the art past the trim, for a printer</Trans></span>
                </label>
                <label className="export-option">
                  <input type="checkbox" checked={shown.cropMarks} onChange={(event) => saveOptions({ ...shown, cropMarks: event.target.checked })} />
                  <span className="export-option-label"><Trans>Crop marks: print the trim lines in the margin</Trans></span>
                </label>
                <label className="export-option">
                  <input
                    type="checkbox"
                    checked={shown.paperFrames}
                    onChange={(event) => saveOptions({ ...shown, paperFrames: event.target.checked })}
                  />
                  <span className="export-option-label"><Trans>Paper frames: blank numbered frames to draw in, without the pictures</Trans></span>
                </label>
                <p className="export-option-help"><Trans>The reading direction is the book’s own setting, so a recipe does not change it.</Trans></p>
              </>
            ) : null}
            {format === 'contact-sheet-pdf' || format === 'timeline-pdf' ? (
              <>
                <label className="export-field">
                  <span className="export-option-label"><Trans>Paper size</Trans></span>
                  <select
                    value={shown.pageSize ?? 'A4'}
                    onChange={(event) => saveOptions({ ...shown, pageSize: event.target.value === 'Letter' ? 'Letter' : 'A4' })}
                  >
                    <option value="A4"><Trans>A4</Trans></option>
                    <option value="Letter"><Trans>US Letter</Trans></option>
                  </select>
                </label>
                {format === 'contact-sheet-pdf' ? (
                <label className="export-option">
                  <input
                    type="checkbox"
                    checked={shown.paperFrames}
                    onChange={(event) => saveOptions({ ...shown, paperFrames: event.target.checked })}
                  />
                  <span className="export-option-label"><Trans>Paper frames: blank numbered frames to draw in, without the pictures</Trans></span>
                </label>
                ) : null}
                {format === 'timeline-pdf' ? (
                  <label className="export-option">
                    <input
                      type="checkbox"
                      checked={shown.timelinePictures}
                      onChange={(event) => saveOptions({ ...shown, timelinePictures: event.target.checked })}
                    />
                    <span className="export-option-label"><Trans>Pictures: show each scene’s pictures as small thumbnails on its bar</Trans></span>
                  </label>
                ) : null}
                {format === 'contact-sheet-pdf' ? (
                  <ColourEmojiControl format="contact-sheet-pdf" shown={shown} onChange={(colourEmoji) => saveOptions({ ...shown, colourEmoji })} />
                ) : null}
              </>
            ) : null}
          </fieldset>

          <div className="export-field export-save-new">
            <label className="export-field">
              <span className="export-option-label"><Trans>Save these settings as a new recipe</Trans></span>
              <input
                type="text"
                value={newName}
                maxLength={80}
                placeholder={t`For example, Beta read`}
                onChange={(event) => setNewName(event.target.value)}
              />
            </label>
            <button type="button" className="button" onClick={saveAsNew} disabled={newName.trim() === ''}>
              <Trans>Save as recipe</Trans>
            </button>
          </div>
        </ModernFold>

        <p className="export-note">
          <Trans>Empty documents are left out and listed in the compile log. Undo removes the file again.</Trans>
        </p>

        <ExportPreviewPanel state={preview} session={session} request={proofRequest} version={version} formatLabel={formatLabelOf(format)} />

        <div className="export-footer">
          {currentNotice === null ? null : (
            <p className={`form-message is-${currentNotice.tone}`} role={currentNotice.tone === 'error' ? 'alert' : 'status'}>
              {currentNotice.text}
            </p>
          )}
          <div className="confirm-actions">
            {currentNotice?.tone === 'error' && currentNotice.hookRequest === requestKey ? (
              <button type="button" className="button" onClick={() => void compile(true)} disabled={busy}>
                <Trans>Compile anyway</Trans>
              </button>
            ) : null}
            <button type="button" className="button" onClick={close} disabled={busy}>
              <Trans>Cancel</Trans>
            </button>
            <button type="button" className="button is-primary" onClick={() => void compile()} disabled={busy}>
              {busy ? t`Compiling…` : t`Compile`}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/**
 * The author line of a recipe. It keeps its own draft and saves when the writer leaves it. It is keyed by the recipe, so a
 * different recipe starts from that recipe's author and never from the one the writer was just typing into.
 */
function AuthorField({ value, onSave }: { value: string; onSave: (author: string) => void }): ReactNode {
  useLingui();
  const [draft, setDraft] = useState(value);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Author on the title page</Trans></span>
      <input
        type="text"
        value={draft}
        maxLength={200}
        placeholder={t`Uses the project’s author when empty`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft.trim() !== value.trim()) onSave(draft);
        }}
      />
    </label>
  );
}

/** The contents list's heading. Empty uses the word of the project's language, so a German book reads Inhalt without any setting. */
function ContentsLabelField({ value, onSave }: { value: string; onSave: (label: string) => void }): ReactNode {
  useLingui();
  const [draft, setDraft] = useState(value);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Contents heading</Trans></span>
      <input
        type="text"
        value={draft}
        maxLength={80}
        placeholder={t`Uses the project language’s word when empty`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft.trim() !== value.trim()) onSave(draft);
        }}
      />
    </label>
  );
}

/**
 * The dialogue table's character limit (dialogue-narrative.md §4), a recipe option. It keeps its own draft and saves when the writer
 * leaves it, as the author line does. Empty is no limit; a value the bus would refuse is said in the dialog (`onInvalid`), and the field
 * goes back to the saved value.
 */
function TeleprompterWidthField({
  value,
  onSave,
  onInvalid,
}: {
  value: number | undefined;
  onSave: (width: number | undefined) => void;
  onInvalid: (text: string) => void;
}): ReactNode {
  useLingui();
  const saved = value === undefined ? '' : String(value);
  const [draft, setDraft] = useState(saved);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Line width in characters</Trans></span>
      <input
        type="number"
        min={1}
        value={draft}
        placeholder={t`The default`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const text = draft.trim();
          if (text === '') {
            if (value !== undefined) onSave(undefined);
            return;
          }
          const width = Number(text);
          if (!Number.isInteger(width) || width < 1) {
            onInvalid('A line width is a whole number of characters above zero, or empty for the default.');
            setDraft(saved);
            return;
          }
          if (width !== value) onSave(width);
        }}
      />
    </label>
  );
}

/** The feed formats' `siteUrl` (web-publishing.md §3): the site's absolute https address, cleared by emptying the field. */
function SiteUrlField({
  value,
  onSave,
  onInvalid,
}: {
  value: string | undefined;
  onSave: (siteUrl: string | undefined) => void;
  onInvalid: (text: string) => void;
}): ReactNode {
  useLingui();
  const saved = value ?? '';
  const [draft, setDraft] = useState(saved);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Site address</Trans></span>
      <input
        type="url"
        value={draft}
        placeholder="https://example.com"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const text = draft.trim();
          if (text === '') {
            if (value !== undefined) onSave(undefined);
            return;
          }
          let ok = false;
          try {
            const url = new URL(text);
            ok = url.protocol === 'https:' && url.hostname !== '';
          } catch {
            ok = false;
          }
          if (!ok) {
            onInvalid('The site address is the feed’s link: an absolute https address, like https://example.com.');
            setDraft(saved);
            return;
          }
          if (text !== value) onSave(text);
        }}
      />
    </label>
  );
}

function CharLimitField({
  value,
  onSave,
  onInvalid,
}: {
  value: number | undefined;
  onSave: (limit: number | undefined) => void;
  onInvalid: (text: string) => void;
}): ReactNode {
  useLingui();
  const saved = value === undefined ? '' : String(value);
  const [draft, setDraft] = useState(saved);
  return (
    <label className="export-field">
      <span className="export-option-label"><Trans>Character limit for each line</Trans></span>
      <input
        type="number"
        min={1}
        max={CHAR_LIMIT_MAX}
        value={draft}
        placeholder={t`No limit`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const text = draft.trim();
          if (text === '') {
            if (value !== undefined) onSave(undefined);
            return;
          }
          const limit = Number(text);
          if (!Number.isInteger(limit) || limit < 1 || limit > CHAR_LIMIT_MAX) {
            onInvalid(`A character limit is a whole number from 1 to ${formatCount(CHAR_LIMIT_MAX)}, or empty for no limit.`);
            setDraft(saved);
            return;
          }
          if (limit !== value) onSave(limit);
        }}
      />
    </label>
  );
}

/** The file's name in `exports/`: the last segment of its path. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** A file name stem for a zip: the name with the characters a file name cannot carry replaced. */
function zipStem(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, '-').trim();
  return cleaned === '' ? 'export' : cleaned;
}

/** The files of one compile in a single zip. The archive is built in the browser, from the bytes the session holds. */
async function zipFiles(files: readonly { readonly name: string; readonly bytes: Uint8Array }[]): Promise<Uint8Array> {
  const { zipSync } = await loadZipEngine();
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) entries[file.name] = file.bytes;
  return zipSync(entries, { level: 6 });
}

/** The panels on the comic pages a selected book or page compiles, or `undefined` when the selection is not a comic. */
function comicPanelCountOf(session: ProjectSession, selectionId: string): number | undefined {
  const tree = session.state.manifest.tree;
  const book = comicBookOf(tree, selectionId);
  if (book === undefined) return undefined;
  const pages = comicPageNodesOf(tree, book.id).filter((page) => book.id === selectionId || page.id === selectionId);
  return pages.reduce((total, page) => total + loadComicPage(page.comicPage).value.panels.length, 0);
}

/** What the status line says about a finished compile: what it holds, what was skipped, and where it went. */
function exportedSentence(digest: ExportCommandDigest, alsoInFolder: boolean, comicPanels?: number): string {
  const skipped = digest.skippedDocs.length;
  const file = fileName(digest.output);
  const holds = holdsOf(digest, comicPanels);
  const files = digest.outputs !== undefined && digest.outputs.length > 1 ? digest.outputs.length : 1;
  const parts = [files > 1 ? t`Exported ${file} (${files} files): ${holds}.` : t`Exported ${file}: ${holds}.`];
  if (skipped > 0) {
    const skippedCount = skipped;
    const skippedText = formatCount(skipped);
    parts.push(t`Skipped ${skippedText} empty ${plural(skippedCount, { one: 'document', other: 'documents' })}.`);
  }
  if (alsoInFolder) parts.push(t`It is also in the project folder.`);
  return parts.join(' ');
}
