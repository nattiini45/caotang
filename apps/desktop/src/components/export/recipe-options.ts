/**
 * Owns the export dialog's recipe options model: the ShownOptions shape the controls bind to,
 * the label tables for the per-format selects, and the mappings between a saved recipe and what
 * the dialog shows (shownOptionsOf, pdfOptionsOf, vendorOf) plus the options object recipe.save
 * writes (recipeOptionsOf). ExportDialog.tsx and the recipe settings fieldset read it.
 */
/* lingui-set comment="The export dialog. Interpolated values: name, title and file are the writer's own names; reason is a failure message; format is a file format name; counts are numbers grouped for the formatter locale." */

import { t } from '@lingui/core/macro';
import { DEFAULT_TEMPLATE, type ExportRecipe } from '@caotang/exporter';
import type { CitationStyleId, HtmlModeOption, RecipeScriptFont, SceneNumbersOption } from '@caotang/bus';
import { PACK_TEMPLATES } from '../../media/prompt-pack-model.js';
import { pictureOptionsOf, shownPictureOptionsOf, type PictureMode, type ShownPictureOptions } from '../../app/export-picture-options.js';

/** The recipe's options as the dialog shows them. An unset option shows the template's default. */
export interface ShownOptions {
  readonly titlePage: boolean;
  readonly toc: boolean;
  readonly author: string;
  /** The academic template's title-page lines (exporter.md §2): institution, course, supervisor. Empty prints nothing. */
  readonly institution: string;
  readonly course: string;
  readonly supervisor: string;
  /** The academic Deckblatt's further lines (exporter.md §2): Fachsemester, Modul, Semester, Matrikelnummer. Empty prints nothing. */
  readonly subjectSemester: string;
  readonly module: string;
  readonly semester: string;
  readonly matriculationNumber: string;
  /** The front and back matter pages (exporter.md §2): the writer's own wording; empty adds no page. */
  readonly abstract: string;
  readonly abbreviations: string;
  readonly appendix: string;
  readonly declaration: string;
  readonly declarationHeading: string;
  readonly listOfFigures: boolean;
  readonly listOfTables: boolean;
  readonly declarationPage: boolean;
  /** `roman-arabic` numbers the front matter in roman and restarts the body at 1 (exporter.md §2). Absent: the format's own. */
  readonly pageNumbering: 'roman-arabic' | undefined;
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
export const PICTURE_MODE_LABELS: Readonly<Record<PictureMode, string>> = {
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
export const SCENE_NUMBER_LABELS: Readonly<Record<SceneNumbersOption, string>> = {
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
export const SCRIPT_FONT_LABELS: Readonly<Record<RecipeScriptFont, string>> = {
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
export const CITATION_STYLE_LABELS: Readonly<Record<CitationStyleId, string>> = {
  get apa() {
    return t`APA`;
  },
  get 'chicago-author-date'() {
    return t`Chicago, author–date`;
  },
  get 'chicago-notes-bibliography'() {
    return t`Chicago, notes`;
  },
  get 'din-1505-2'() {
    return t`DIN 1505-2`;
  },
  get 'harvard-cite-them-right'() {
    return t`Harvard`;
  },
  get oscola() {
    return t`OSCOLA`;
  },
};

/** The layout templates, in the words the dialog shows (exporter.md §2, Export templates). */
export const TEMPLATE_LABELS: Readonly<Record<string, string>> = {
  get default() {
    return t`Default`;
  },
  get academic() {
    return t`Academic`;
  },
  get professional() {
    return t`Professional`;
  },
};

/** The notes placements, in the words the dialog shows (exporter.md §3). */
export const NOTES_LABELS: Readonly<Record<'footnote' | 'endnote', string>> = {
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

/** The papers the PDFs are drawn on. */
type PageSize = 'A4' | 'Letter';

/**
 * The vendor template a recipe names, or empty. A recipe's `templateId` is a layout template for every format but the prompt pack
 * (the seeded Manuscript recipe carries `default`), so it is a vendor only when it is one of the installed vendor templates.
 */
export function vendorOf(recipe: ExportRecipe | undefined): string {
  const id = recipe?.templateId;
  return id !== undefined && PACK_TEMPLATES.some((template) => template.id === id) ? id : '';
}

export function shownOptionsOf(recipe: ExportRecipe | undefined): ShownOptions {
  return {
    titlePage: recipe?.options?.titlePage ?? DEFAULT_TEMPLATE.titlePage,
    toc: recipe?.options?.toc ?? DEFAULT_TEMPLATE.toc,
    author: recipe?.options?.author ?? '',
    institution: recipe?.options?.institution ?? '',
    course: recipe?.options?.course ?? '',
    supervisor: recipe?.options?.supervisor ?? '',
    subjectSemester: recipe?.options?.subjectSemester ?? '',
    module: recipe?.options?.module ?? '',
    semester: recipe?.options?.semester ?? '',
    matriculationNumber: recipe?.options?.matriculationNumber ?? '',
    abstract: recipe?.options?.abstract ?? '',
    abbreviations: recipe?.options?.abbreviations ?? '',
    appendix: recipe?.options?.appendix ?? '',
    declaration: recipe?.options?.declaration ?? '',
    declarationHeading: recipe?.options?.declarationHeading ?? '',
    listOfFigures: recipe?.options?.listOfFigures ?? false,
    listOfTables: recipe?.options?.listOfTables ?? false,
    declarationPage: recipe?.options?.declarationPage ?? false,
    pageNumbering: recipe?.options?.pageNumbering,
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

/**
 * The recipe's options as `recipe.save` writes them: a value left at its template default is
 * left out, so a recipe saved without it stays as it was. Replacing the chosen recipe and saving
 * a new one both write through this.
 */
export function recipeOptionsOf(shown: ShownOptions): NonNullable<ExportRecipe['options']> {
  const author = shown.author.trim();
  const institution = shown.institution.trim();
  const course = shown.course.trim();
  const supervisor = shown.supervisor.trim();
  const subjectSemester = shown.subjectSemester.trim();
  const module = shown.module.trim();
  const semester = shown.semester.trim();
  const matriculationNumber = shown.matriculationNumber.trim();
  const abstract = shown.abstract.trim();
  const abbreviations = shown.abbreviations.trim();
  const appendix = shown.appendix.trim();
  const declaration = shown.declaration.trim();
  const declarationHeading = shown.declarationHeading.trim();
  const contentsLabel = shown.contentsLabel.trim();
  return {
    titlePage: shown.titlePage,
    toc: shown.toc,
    ...(author === '' ? {} : { author }),
    ...(institution === '' ? {} : { institution }),
    ...(course === '' ? {} : { course }),
    ...(supervisor === '' ? {} : { supervisor }),
    ...(subjectSemester === '' ? {} : { subjectSemester }),
    ...(module === '' ? {} : { module }),
    ...(semester === '' ? {} : { semester }),
    ...(matriculationNumber === '' ? {} : { matriculationNumber }),
    ...(abstract === '' ? {} : { abstract }),
    ...(abbreviations === '' ? {} : { abbreviations }),
    ...(appendix === '' ? {} : { appendix }),
    ...(declaration === '' ? {} : { declaration }),
    ...(declarationHeading === '' ? {} : { declarationHeading }),
    ...(shown.listOfFigures ? { listOfFigures: true } : {}),
    ...(shown.listOfTables ? { listOfTables: true } : {}),
    ...(shown.declarationPage ? { declarationPage: true } : {}),
    ...(shown.pageNumbering === undefined ? {} : { pageNumbering: shown.pageNumbering }),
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
  };
}
