/**
 * The thin styling layer — [exporter.md §2 (Render) and §3](../../../docs/architecture/exporter.md).
 *
 * A template says what a chapter heading reads, what a scene break looks like, which
 * lines the title page prints, whether headings and paragraphs are numbered, and
 * whether the title page and contents list are on by default. It does not change
 * the structure of the output; the flatten stage decided that. Three fixed templates
 * ship (#424), chosen per block kind with no designer: `default`, `academic` and
 * `professional`. An unknown template id falls back to `default` and says so in the
 * compile log, rather than refusing the compile.
 */

/** The lines a title page may print under its title, in the order the template lists them. */
export type TitlePageField = 'author' | 'institution' | 'course' | 'supervisor' | 'subjectSemester' | 'module' | 'semester' | 'matriculationNumber' | 'date';

export interface ExportTemplate {
  readonly id: string;
  readonly titlePage: boolean;
  readonly toc: boolean;
  /** The lines printed under the title, in order (exporter.md §2). A field with no value prints nothing; `date` is always set. */
  readonly titlePageFields: readonly TitlePageField[];
  /**
   * `{chapterNumber}` and `{chapterTitle}` are filled in, and `{partNumber}` and `{partTitle}` with the part the chapter sits in
   * (empty outside a part); the spec's default is `{chapterNumber}. {chapterTitle}`. Chapter numbers run on across parts.
   * `{headingNumber}` is the heading's place in the compile's one numbering sequence (`1`, `1.1`, `1.1.1`, exporter.md §2); a
   * pattern that does not name it is written as it always was.
   */
  readonly chapterLabel: string;
  /**
   * A part heading (a folder that holds chapters, project-format §2): `{partNumber}`, `{partTitle}` and `{headingNumber}` are
   * filled in. The default is the title alone, because a writer's part titles usually carry their own word for it ("Part One", "Erster Teil").
   */
  readonly partLabel: string;
  /** A `section` scene's heading: `{sectionTitle}` and `{headingNumber}` are filled in. The default is the title alone. */
  readonly sectionLabel: string;
  /**
   * When true, the renderers that otherwise keep a house-style heading (plain text's `CHAPTER 1. TITLE`, the prose PDF's
   * uppercase heading) print the template's numbered heading label instead, so the professional template's numbers survive there.
   */
  readonly numberedHeadings: boolean;
  /**
   * When true, each numbered paragraph of a scene takes the next number one level below the heading or section it sits in,
   * from the same sequence as the headings: a chapter's first paragraph is `1.1`, a section's first is `1.1.1`, and a
   * section heading after two paragraphs continues the same counter (`1.3`), so no number means two things.
   */
  readonly paragraphNumbers: boolean;
  /** exporter.md E4: `***` for Markdown (it is the CommonMark thematic break), `* * *` for the plain-text family. */
  readonly separator: { readonly md: string; readonly plain: string };
}

export const DEFAULT_TEMPLATE_ID = 'default';
export const ACADEMIC_TEMPLATE_ID = 'academic';
export const PROFESSIONAL_TEMPLATE_ID = 'professional';

export const DEFAULT_TEMPLATE: ExportTemplate = {
  id: DEFAULT_TEMPLATE_ID,
  titlePage: true,
  toc: true,
  titlePageFields: ['author', 'date'],
  chapterLabel: '{chapterNumber}. {chapterTitle}',
  partLabel: '{partTitle}',
  sectionLabel: '{sectionTitle}',
  numberedHeadings: false,
  paragraphNumbers: false,
  separator: { md: '***', plain: '* * *' },
};

/** A university submission: the default layout, with the title page's institution, course, supervisor and date lines. */
export const ACADEMIC_TEMPLATE: ExportTemplate = {
  id: ACADEMIC_TEMPLATE_ID,
  titlePage: true,
  toc: true,
  titlePageFields: ['author', 'institution', 'course', 'subjectSemester', 'supervisor', 'module', 'semester', 'matriculationNumber', 'date'],
  chapterLabel: '{chapterNumber}. {chapterTitle}',
  partLabel: '{partTitle}',
  sectionLabel: '{sectionTitle}',
  numberedHeadings: false,
  paragraphNumbers: false,
  separator: { md: '***', plain: '* * *' },
};

/** A report: hierarchical heading numbers (`1`, `1.1`, `1.1.1`) and numbered paragraphs. */
export const PROFESSIONAL_TEMPLATE: ExportTemplate = {
  id: PROFESSIONAL_TEMPLATE_ID,
  titlePage: true,
  toc: true,
  titlePageFields: ['author', 'date'],
  chapterLabel: '{headingNumber} {chapterTitle}',
  partLabel: '{headingNumber} {partTitle}',
  sectionLabel: '{headingNumber} {sectionTitle}',
  numberedHeadings: true,
  paragraphNumbers: true,
  separator: { md: '***', plain: '* * *' },
};

/** Every template this build knows, in the order the compile dialog offers them. */
export const EXPORT_TEMPLATES: readonly ExportTemplate[] = [DEFAULT_TEMPLATE, ACADEMIC_TEMPLATE, PROFESSIONAL_TEMPLATE];

export interface ResolvedTemplate {
  readonly template: ExportTemplate;
  /** Set when the requested id was not known, so the compile log can say the default was used. */
  readonly note?: string;
}

export function resolveTemplate(id: string | undefined): ResolvedTemplate {
  if (id === undefined || id === DEFAULT_TEMPLATE_ID) return { template: DEFAULT_TEMPLATE };
  const found = EXPORT_TEMPLATES.find((template) => template.id === id);
  if (found !== undefined) return { template: found };
  return {
    template: DEFAULT_TEMPLATE,
    note: `template "${id}" is not known in this build, so the ${DEFAULT_TEMPLATE_ID} template was used`,
  };
}

/** Fills `{name}` placeholders. A name with no value is left as written, so a typo shows up in the output. */
export function fill(pattern: string, values: Readonly<Record<string, string | number>>): string {
  return pattern.replace(/\{([A-Za-z]+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : whole,
  );
}

/** The part a chapter heading sits in, for the template's `{partNumber}` and `{partTitle}`. */
export interface EnclosingPart {
  readonly number: number;
  readonly title: string;
}

export function chapterLabel(template: ExportTemplate, number: number, title: string, part?: EnclosingPart, headingNumber?: string): string {
  return fill(template.chapterLabel, {
    chapterNumber: number,
    chapterTitle: title,
    partNumber: part === undefined ? '' : part.number,
    partTitle: part === undefined ? '' : part.title,
    ...(headingNumber === undefined ? {} : { headingNumber }),
  });
}

export function partLabel(template: ExportTemplate, number: number, title: string, headingNumber?: string): string {
  return fill(template.partLabel, {
    partNumber: number,
    partTitle: title,
    ...(headingNumber === undefined ? {} : { headingNumber }),
  });
}

/** A `section` scene's heading: its title alone by default, or numbered by a template whose `sectionLabel` names `{headingNumber}`. */
export function sectionLabel(template: ExportTemplate, headingNumber: string, title: string): string {
  return fill(template.sectionLabel, { headingNumber, sectionTitle: title });
}

/**
 * The anchor a Markdown renderer's contents list links to. GitHub's rule, which is
 * what a Markdown reader generates for a heading: lower-case, punctuation dropped,
 * spaces as hyphens. `1. The Landing` → `1-the-landing`.
 */
export function anchorOf(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .trim()
    .replace(/ /g, '-');
}

const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const FORBIDDEN_IN_FILENAME = '<>:"/\\|?*';

/** `text` without its trailing run of dots and spaces: a scan from the end, not a `[. ]+$` regex, which backtracks quadratically on `. . . . x`. */
function trimEndDotsAndSpaces(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === '.' || text[end - 1] === ' ')) end--;
  return text.slice(0, end);
}

/**
 * A title made safe to use as a file name in `exports/` on every platform the
 * artifact folder may be synced to. Reserved characters and control characters
 * become spaces; trailing dots and spaces go (Windows drops them); the stem is
 * capped; and the device names get a leading underscore — matched on the part before the first
 * dot as well as the whole stem, since Windows reserves `CON.txt` too.
 * A title with nothing left is the project language's word for an untitled document (i18n.md §7.1), "Untitled" by default.
 */
export function fileStem(title: string, untitled = 'Untitled'): string {
  const collapsed = [...title]
    .map((ch) => (ch.charCodeAt(0) < 32 || FORBIDDEN_IN_FILENAME.includes(ch) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  const cleaned = trimEndDotsAndSpaces(collapsed)
    .slice(0, 120)
    .trim();
  if (cleaned.length === 0) return untitled;
  const device = cleaned.split('.')[0] ?? cleaned;
  return RESERVED_WINDOWS_NAME.test(device) ? `_${cleaned}` : cleaned;
}

/**
 * A file name with `-n` put before its extension, the auto-versioning rule of exporter.md §2:
 * `Book.md` at 2 is `Book-2.md`, and `Book.ink.json` at 2 is `Book.ink-2.json`. The extension is the
 * last dot, so a name with a dot in its stem keeps it.
 */
export function suffixName(name: string, n: number): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`;
}
