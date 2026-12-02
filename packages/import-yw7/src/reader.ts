/**
 * The yWriter `.yw7` project reader (#291): one XML file, UTF-8 or UTF-16 (the mobile app writes UTF-16), read by the
 * shared namespace-aware reader. Written from the file format only — the upstream application is GPL, so nothing of
 * its code is consulted or copied.
 *
 * The tree: `YWRITER7 > CHAPTERS > CHAPTER` holds `Scenes > ScID` references into `SCENES > SCENE`; a `SectionStart`
 * chapter opens a part. `Type` non-zero (notes, to-do, unused) chapters and `PROJECTNOTES` become Research. A scene's
 * `Desc` is its synopsis, `SceneContent` its text with `[i]`/`[b]`/`[h1]`-`[h3]` markup, `Status` 1-5 a status word,
 * `Characters`/`Items` its expected cast and `Locations` its scene attachments (the first character is the point of
 * view), `Goal`/`Conflict`/`Outcome` and `Notes` its notes, `Tags` keywords, `Unused` an "unused" keyword with the
 * compile-exclusion approximation named in the losses, `Day` the day offset and `LastsDays` the duration.
 * `CHARACTERS`, `LOCATIONS` and `ITEMS` become codex rows with a details page.
 */

import { childElements, firstChild, readXml, textOf, type XmlElement } from '@caotang/import-read/xml';
import { escapePlainMarkdown } from '@caotang/import-read/text';

const BODY_CHARS = 1_000_000;
const NOTE_CHARS = 50_000;
const SYNOPSIS_CHARS = 2_000;

export interface Yw7Scene {
  readonly id: string;
  readonly title: string;
  readonly synopsis: string;
  readonly body: string;
  readonly keywords: readonly string[];
  readonly notes: readonly string[];
  readonly status?: string;
  readonly pov?: string;
  readonly dayOffset?: number;
  /** Epoch day of a `SpecificDateTime` date, before the preview chooses its day zero. */
  readonly absoluteDay?: number;
  readonly durationDays?: number;
  readonly expectedPresent: readonly string[];
  readonly locations: readonly string[];
}

export interface Yw7Chapter {
  readonly id: string;
  readonly title: string;
  readonly synopsis: string;
  readonly scenes: readonly Yw7Scene[];
}

export interface Yw7Part {
  readonly title: string;
  readonly chapters: readonly Yw7Chapter[];
}

export interface Yw7CodexRow {
  readonly id: string;
  readonly name: string;
  readonly kind: 'character' | 'location' | 'item';
  readonly aliases: readonly string[];
  readonly page: { readonly title: string; readonly body: string };
}

export interface Yw7Loss {
  readonly code: 'clock-time' | 'calendar-date' | 'sub-day-duration' | 'markup-tag' | 'markup-underline' | 'field';
  readonly message?: string;
  readonly count?: number;
  /** Machine-readable context for the preview's localised sentence. */
  readonly subject?: 'image' | 'unused-scene' | 'invalid-date' | 'research-chapter' | 'truncated-body' | 'truncated-notes' | 'truncated-title';
  readonly title?: string;
  readonly value?: string;
  readonly detail?: string;
}

export interface Yw7Research {
  readonly title: string;
  readonly body: string;
}

export interface Yw7Project {
  readonly title?: string;
  readonly author?: string;
  readonly wordTarget?: number;
  readonly wordTargetDeadline?: string;
}

export interface Yw7Import {
  readonly project: Yw7Project;
  readonly parts: readonly Yw7Part[];
  readonly codex: readonly Yw7CodexRow[];
  readonly research: readonly Yw7Research[];
  readonly losses: readonly Yw7Loss[];
}

export type Yw7Error =
  | { readonly kind: 'not-yw7' }
  | { readonly kind: 'too-large'; readonly bytes: number }
  | { readonly kind: 'bad-xml'; readonly message: string }
  | { readonly kind: 'empty' };

export type Yw7Result = { readonly ok: true; readonly value: Yw7Import } | { readonly ok: false; readonly error: Yw7Error };

/** The status names 1-5 when the caller supplies none (the file's own STATUS list is honoured first). */
export interface Yw7Labels {
  readonly status1?: string;
  readonly status2?: string;
  readonly status3?: string;
  readonly status4?: string;
  readonly status5?: string;
}

export interface Yw7ReadOptions {
  readonly labels?: Yw7Labels;
}

export const DEFAULT_YW7_STATUS = ['Outline', 'Draft', '1st Edit', '2nd Edit', 'Done'] as const;

const stripControls = (text: string): string => [...text].map((char) => { const code = char.charCodeAt(0); return code < 32 && char !== '\n' && char !== '\t' ? '' : char === '\u007F' ? '' : char; }).join('');

const cut = (text: string, chars: number): string => (text.length <= chars ? text : `${text.slice(0, chars - 1).trimEnd()}…`);

const cutTitle = (title: string, losses: Yw7Loss[]): string => {
  const chars = [...title];
  if (chars.length <= 200) return title;
  losses.push({ code: 'field', subject: 'truncated-title', title, value: '200', message: `The title "${title}" is too long; text after 200 characters is left out.` });
  return `${chars.slice(0, 199).join('').trimEnd()}…`;
};

const cutReported = (text: string, chars: number, losses: Yw7Loss[], title: string, detail: string): string => {
  if (text.length > chars) losses.push({ code: 'field', subject: 'truncated-notes', title, detail, value: String(chars), message: `The ${detail} of "${title}" is too long; text after ${chars} characters is left out.` });
  return cut(text, chars);
};

const escapePlain = (text: string): string => text.split('\n').map(escapePlainMarkdown).join('\n');

/** Whitespace stays outside an emphasis delimiter, where CommonMark can read the delimiter. */
const wrapEmphasis = (content: string, delimiter: string): string => {
  const lead = /^\s*/.exec(content)?.[0] ?? '';
  const trail = /\s*$/.exec(content)?.[0] ?? '';
  const body = content.slice(lead.length, content.length - trail.length);
  return body === '' ? content : `${lead}${delimiter}${body}${delimiter}${trail}`;
};

/** A yWriter markup field as Markdown text, with literal prose escaped and the formatting the import could not keep counted. */
function readMarkupMode(text: string, markdown: boolean): { text: string; underlined: number; unknown: number } {
  const source = stripControls(text).replace(/\r\n?/g, '\n');
  const escapeText = markdown ? escapePlain : (value: string): string => value;
  let underlined = 0;
  let unknown = 0;

  const parse = (start: number, endTag: string | undefined, depth: number): { out: string; pos: number; closed: boolean } => {
    let out = '';
    let pos = start;
    while (pos < source.length) {
      const open = source.indexOf('[', pos);
      if (open === -1) {
        out += escapeText(source.slice(pos));
        pos = source.length;
        break;
      }
      out += escapeText(source.slice(pos, open));
      const match = /^\[(\/?)([a-zA-Z][a-zA-Z0-9]*)\]/.exec(source.slice(open));
      if (match === null) {
        out += escapeText('[');
        pos = open + 1;
        continue;
      }
      const token = match[0];
      const tag = (match[2] ?? '').toLowerCase();
      const after = open + token.length;
      if (match[1] === '/') {
        if (endTag !== undefined && tag === endTag) return { out, pos: after, closed: true };
        out += escapeText(token);
        pos = after;
        continue;
      }
      if (depth >= 32) {
        out += escapeText(token);
        pos = after;
        continue;
      }
      const inner = parse(after, tag, depth + 1);
      if (!inner.closed) {
        out += escapeText(token) + inner.out;
        pos = inner.pos;
        continue;
      }
      if (markdown && tag === 'i') out += wrapEmphasis(inner.out, '_');
      else if (markdown && tag === 'b') out += wrapEmphasis(inner.out, '**');
      else if (markdown && /^h[1-3]$/.test(tag)) out += `${'#'.repeat(Number(tag.slice(1)))} ${inner.out.trim()}`;
      else {
        if (tag === 'u') underlined += 1;
        else if (!['i', 'b', 'h1', 'h2', 'h3'].includes(tag)) unknown += 1;
        out += inner.out;
      }
      pos = inner.pos;
    }
    return { out, pos, closed: false };
  };

  return { text: parse(0, undefined, 0).out, underlined, unknown };
}

/** A yWriter markup field as Markdown text, with literal prose escaped and the formatting the import could not keep counted. */
export function readMarkup(text: string): { text: string; underlined: number; unknown: number } {
  return readMarkupMode(text, true);
}

/** A yWriter markup field as the plain text of a synopsis: formatting marks go, their words stay. */
export function readPlainMarkup(text: string): { text: string; underlined: number; unknown: number } {
  return readMarkupMode(text, false);
}

/** The scene text's `[i]`/`[b]`/`[hN]` marks become Markdown; underline and unknown formatting are counted. */
export function sceneMarkup(text: string): { body: string; dropped: number; underlined: number; unknown: number } {
  const read = readMarkup(text);
  return { body: read.text, dropped: read.underlined + read.unknown, underlined: read.underlined, unknown: read.unknown };
}


const int = (text: string | undefined): number | undefined => {
  if (text === undefined || !/^-?\d+$/.test(text.trim())) return undefined;
  const value = Number(text.trim());
  return Number.isSafeInteger(value) ? value : undefined;
};

const epochDay = (year: number, month: number, day: number): number | undefined => {
  // Date.UTC maps years 0-99 to 1900-1999; setUTCFullYear keeps the year the file wrote.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  const value = Math.floor(date.getTime() / 86_400_000);
  return Math.abs(value) <= 10_000_000 ? value : undefined;
};

const specificDate = (text: string): { day: number; time?: string } | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text.trim());
  if (match === null) return undefined;
  const day = epochDay(Number(match[1]), Number(match[2]), Number(match[3]));
  if (day === undefined) return undefined;
  if (match[4] !== undefined && (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] ?? 0) > 59)) return undefined;
  const time = match[4] === undefined ? undefined : `${match[4]}:${match[5]}${match[6] === undefined ? '' : `:${match[6]}`}`;
  return { day, ...(time === undefined ? {} : { time }) };
};

const field = (element: XmlElement, name: string): string | undefined => {
  const child = firstChild(element, name);
  return child === undefined ? undefined : textOf(child).trim();
};

const flag = (text: string | undefined): boolean => text === '1' || text === '-1';

function codexRow(element: XmlElement, kind: Yw7CodexRow['kind'], losses: Yw7Loss[], markup: (text: string) => string): Yw7CodexRow | undefined {
  const id = field(element, 'ID') ?? '';
  const name = field(element, 'Title') ?? '';
  if (name === '') return undefined;
  const alias = field(element, 'AKA');
  const aliases = alias === undefined || alias.trim() === '' ? [] : [alias.trim()];
  const sections: string[] = [];
  const fullName = field(element, 'FullName');
  if (fullName !== undefined && fullName !== name) sections.push(`Name: ${fullName}`);
  for (const [key, heading] of [
    ['Desc', 'Description'],
    ['Bio', 'Biography'],
    ['Goals', 'Goals'],
    ['Notes', 'Notes'],
  ] as const) {
    const value = field(element, key);
    if (value !== undefined && value !== '') sections.push(`## ${heading}\n\n${cutReported(markup(value), NOTE_CHARS, losses, name, heading.toLowerCase())}`);
  }
  const image = field(element, 'ImageFile');
  if (image !== undefined && image !== '') losses.push({ code: 'field', subject: 'image', title: name, value: image, message: `The picture "${image}" of "${name}" is named but is not in the file.` });
  const body = sections.length === 0 ? `# ${name}` : `# ${name}\n\n${sections.join('\n\n')}`;
  return { id, name, kind, aliases, page: { title: name, body } };
}

export function readYw7(bytes: Uint8Array, options: Yw7ReadOptions = {}): Yw7Result {
  const parsed = readXml(bytes);
  if (!parsed.ok) {
    return parsed.error.code === 'too-large'
      ? { ok: false, error: { kind: 'too-large', bytes: bytes.length } }
      : { ok: false, error: { kind: 'bad-xml', message: parsed.error.message } };
  }
  const root = parsed.document.root;
  if (root.local !== 'YWRITER7' && root.local !== 'YW7') return { ok: false, error: { kind: 'not-yw7' } };

  const losses: Yw7Loss[] = [];
  let underlinedMarkup = 0;
  let unknownMarkup = 0;
  const markup = (text: string): string => {
    const read = readMarkup(text);
    underlinedMarkup += read.underlined;
    unknownMarkup += read.unknown;
    return read.text;
  };
  const markupPlain = (text: string): string => {
    const read = readPlainMarkup(text);
    underlinedMarkup += read.underlined;
    unknownMarkup += read.unknown;
    return read.text;
  };

  // Codex first: a scene's declared cast resolves to entry names.
  const codex: Yw7CodexRow[] = [];
  // IDs restart per section, so each section keeps its own map.
  const namesBySection = { CHARACTERS: new Map<string, string>(), LOCATIONS: new Map<string, string>(), ITEMS: new Map<string, string>() };
  for (const [block, kind, tag] of [
    ['CHARACTERS', 'character', 'CHARACTER'],
    ['LOCATIONS', 'location', 'LOCATION'],
    ['ITEMS', 'item', 'ITEM'],
  ] as const) {
    const section = firstChild(root, block);
    if (section === undefined) continue;
    for (const element of childElements(section, tag)) {
      const row = codexRow(element, kind, losses, markup);
      if (row === undefined) continue;
      codex.push(row);
      if (row.id !== '') namesBySection[block].set(row.id, row.name);
    }
  }

  const statusName = (raw: string | undefined): string | undefined => {
    const code = int(raw);
    if (code === undefined || code < 1 || code > 5) return undefined;
    const labels = options.labels;
    return [labels?.status1, labels?.status2, labels?.status3, labels?.status4, labels?.status5][code - 1] ?? DEFAULT_YW7_STATUS[code - 1];
  };

  const scenesById = new Map<string, Yw7Scene>();
  const scenesEl = firstChild(root, 'SCENES');
  if (scenesEl !== undefined) {
    for (const scene of childElements(scenesEl, 'SCENE')) {
      const id = field(scene, 'ID') ?? `scene-${scenesById.size + 1}`;
      const title = cutTitle(field(scene, 'Title') || `Scene ${id}`, losses);
      const desc = field(scene, 'Desc');
      const content = sceneMarkup(field(scene, 'SceneContent') ?? '');
      underlinedMarkup += content.underlined;
      unknownMarkup += content.unknown;
      const keywords: string[] = [];
      const notes: string[] = [];
      const tags = field(scene, 'Tags');
      if (tags !== undefined) {
        for (const name of tags.split(';').map((item) => item.trim()).filter((item) => item !== '').slice(0, 32)) keywords.push(name.slice(0, 64));
      }
      const sceneFields = firstChild(scene, 'Fields');
      const sceneType = sceneFields === undefined ? undefined : field(sceneFields, 'Field_SceneType');
      const sceneKind = sceneType === '1' ? 'notes' : sceneType === '2' ? 'to-do' : firstChild(scene, 'Unused') === undefined ? undefined : 'unused';
      if (sceneKind !== undefined) {
        keywords.push(sceneKind);
        losses.push({ code: 'field', subject: 'unused-scene', title, detail: sceneKind, message: `"${title}" is a yWriter ${sceneKind} scene. It stays in the manuscript with the ${sceneKind} keyword; Caotang has no compile exclusion for it.` });
      }
      for (const key of ['Goal', 'Conflict', 'Outcome', 'Notes'] as const) {
        const value = field(scene, key);
        if (value !== undefined && value !== '') notes.push(`${key === 'Notes' ? '' : `${key}: `}${cutReported(markup(value), NOTE_CHARS, losses, title, key.toLowerCase())}`);
      }
      const cast = new Set<string>();
      const locations = new Set<string>();
      let pov: string | undefined;
      const characters = firstChild(scene, 'Characters');
      if (characters !== undefined) {
        for (const ref of childElements(characters, 'CharID')) {
          const name = namesBySection.CHARACTERS.get(textOf(ref).trim());
          if (name === undefined) continue;
          if (pov === undefined) pov = name;
          cast.add(name);
        }
      }
      const locationRefs = firstChild(scene, 'Locations');
      if (locationRefs !== undefined) {
        for (const ref of childElements(locationRefs, 'LocID')) {
          const name = namesBySection.LOCATIONS.get(textOf(ref).trim());
          if (name !== undefined) locations.add(name);
        }
      }
      const itemRefs = firstChild(scene, 'Items');
      if (itemRefs !== undefined) {
        for (const ref of [...childElements(itemRefs, 'ItmID'), ...childElements(itemRefs, 'ItemID')]) {
          const name = namesBySection.ITEMS.get(textOf(ref).trim());
          if (name !== undefined) cast.add(name);
        }
      }
      const specificEl = firstChild(scene, 'SpecificDateTime');
      const specificText = specificEl === undefined ? undefined : textOf(specificEl).trim();
      const specific = specificText === undefined || specificText === '' ? undefined : specificDate(specificText);
      const legacyWhen = specificEl === undefined && field(scene, 'Date') !== undefined ? `${field(scene, 'Date')} ${field(scene, 'Time') ?? ''}`.trim() : undefined;
      const legacy = legacyWhen === undefined || legacyWhen === '' ? undefined : specificDate(legacyWhen);
      const absolute = specific ?? legacy;
      const when = specificText ?? legacyWhen;
      const day = specificEl === undefined && specificText === undefined ? int(field(scene, 'Day')) : undefined;
      const hour = specificEl === undefined ? int(field(scene, 'Hour')) : undefined;
      const minute = specificEl === undefined ? int(field(scene, 'Minute')) : undefined;
      if (hour !== undefined || minute !== undefined) {
        losses.push({ code: 'clock-time', title, message: `The clock time of "${title}" sits in its notes: the timeline counts days.` });
        notes.push(`Time of day: ${hour ?? 0} h ${minute ?? 0} min`);
      }
      if (when !== undefined && when !== '') {
        losses.push({ code: 'calendar-date', title, value: when, message: `The date "${when}" of "${title}" is re-anchored to a story day; its exact date sits in its notes.` });
        notes.push(`When: ${when}`);
        const clock = absolute?.time;
        if (clock !== undefined && clock !== '00:00' && clock !== '00:00:00') {
          losses.push({ code: 'clock-time', title, message: `The clock time of "${title}" sits in its notes: the timeline counts days.` });
        }
        if (absolute === undefined) losses.push({ code: 'field', subject: 'invalid-date', title, value: when, message: `The date "${when}" of "${title}" could not be read as a calendar date.` });
      }
      const lastsDays = int(field(scene, 'LastsDays'));
      const lastsHours = int(field(scene, 'LastsHours'));
      const lastsMinutes = int(field(scene, 'LastsMinutes'));
      if ((lastsHours !== undefined && lastsHours > 0) || (lastsMinutes !== undefined && lastsMinutes > 0)) {
        losses.push({ code: 'sub-day-duration', title, message: `The sub-day duration of "${title}" sits in its notes: durations are whole days.` });
        notes.push(`Lasts: ${[lastsHours !== undefined && lastsHours > 0 ? `${lastsHours} h` : '', lastsMinutes !== undefined && lastsMinutes > 0 ? `${lastsMinutes} min` : ''].filter((part) => part !== '').join(', ')}`);
      }
      const status = statusName(field(scene, 'Status'));
      if (content.body.length > BODY_CHARS) losses.push({ code: 'field', subject: 'truncated-body', title, message: `"${title}" is longer than one scene can hold; text after ${BODY_CHARS} characters is left out.` });
      scenesById.set(id, {
        id,
        title,
        synopsis: desc === undefined ? '' : cutReported(markupPlain(desc), SYNOPSIS_CHARS, losses, title, 'synopsis'),
        body: content.body.slice(0, BODY_CHARS),
        keywords,
        notes,
        ...(status === undefined ? {} : { status }),
        ...(pov === undefined ? {} : { pov }),
        expectedPresent: [...cast],
        locations: [...locations],
        ...(day === undefined ? {} : { dayOffset: day }),
        ...(absolute === undefined ? {} : { absoluteDay: absolute.day }),
        ...(lastsDays === undefined || lastsDays < 0 ? {} : { durationDays: lastsDays }),
      });
    }
  }

  const projectEl = firstChild(root, 'PROJECT');
  const wordTarget = projectEl === undefined ? undefined : int(field(projectEl, 'WordTarget'));
  const wordTargetDeadline = projectEl === undefined ? undefined : field(projectEl, 'WordTargetEndDate');
  const project: Yw7Project = {
    ...(projectEl === undefined || field(projectEl, 'Title') === undefined || field(projectEl, 'Title') === '' ? {} : { title: field(projectEl, 'Title') }),
    ...(projectEl === undefined || field(projectEl, 'AuthorName') === undefined || field(projectEl, 'AuthorName') === '' ? {} : { author: field(projectEl, 'AuthorName') }),
    ...(wordTarget === undefined || wordTarget <= 0 ? {} : { wordTarget }),
    ...(wordTargetDeadline === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(wordTargetDeadline) ? {} : { wordTargetDeadline }),
  };

  // Chapters and parts in document order; a Type != 0 chapter (notes, to-do, unused) goes to Research.
  const parts: { title: string; chapters: Yw7Chapter[] }[] = [];
  const research: Yw7Research[] = [];
  const chaptersEl = firstChild(root, 'CHAPTERS');
  const ordered = new Set<string>();
  if (chaptersEl !== undefined) {
    for (const chapter of childElements(chaptersEl, 'CHAPTER')) {
      const title = cutTitle(field(chapter, 'Title') || 'Chapter', losses);
      const desc = field(chapter, 'Desc');
      const scenes: Yw7Scene[] = [];
      const refs = firstChild(chapter, 'Scenes');
      if (refs !== undefined) {
        for (const ref of childElements(refs, 'ScID')) {
          const scene = scenesById.get(textOf(ref).trim());
          if (scene === undefined) continue;
          scenes.push(scene);
          ordered.add(scene.id);
        }
      }
      const unused = firstChild(chapter, 'Unused') !== undefined;
      const chapterType = int(field(chapter, 'ChapterType'));
      const legacyType = int(field(chapter, 'Type'));
      const type = chapterType === 2 ? 2 : chapterType === 1 ? 1 : chapterType === 0 ? (unused ? 3 : 0) : legacyType === 1 ? 1 : unused ? 3 : 0;
      if (type !== 0) {
        const kind = type === 1 ? 'notes' : type === 2 ? 'to-do' : 'unused';
        const body = [`# ${title}`, ...(desc === undefined || desc === '' ? [] : [markup(desc)]), ...scenes.flatMap((scene) => [`## ${scene.title}`, ...(scene.synopsis === '' ? [] : [escapePlain(scene.synopsis)]), ...(scene.notes.length === 0 ? [] : [scene.notes.join('\n\n')]), ...(scene.body === '' ? [] : [scene.body])])].join('\n\n');
        research.push({ title, body });
        if (scenes.length > 0) losses.push({ code: 'field', subject: 'research-chapter', title, detail: kind, message: `"${title}" is a ${kind} chapter; its scenes went to Research with it.` });
        continue;
      }
      const chapterRow: Yw7Chapter = {
        id: field(chapter, 'ID') ?? `chapter-${parts.reduce((sum, part) => sum + part.chapters.length, 0) + 1}`,
        title,
        synopsis: desc === undefined ? '' : cutReported(markupPlain(desc), SYNOPSIS_CHARS, losses, title, 'synopsis'),
        scenes,
      };
      const sectionStart = flag(field(chapter, 'SectionStart'));
      if (sectionStart || parts.length === 0) {
        // A part-start chapter opens the part; the scenes it lists stay under its own title as the part's first chapter.
        parts.push({ title: sectionStart ? title : 'Manuscript', chapters: sectionStart && scenes.length === 0 ? [] : [chapterRow] });
        continue;
      }
      parts[parts.length - 1]?.chapters.push(chapterRow);
    }
  }
  const orphans = [...scenesById.values()].filter((scene) => !ordered.has(scene.id));
  if (orphans.length > 0) parts.push({ title: 'Unsorted', chapters: [{ id: 'unsorted', title: 'Unsorted', synopsis: '', scenes: orphans }] });

  const projectNotes = firstChild(root, 'PROJECTNOTES');
  if (projectNotes !== undefined) {
    for (const note of childElements(projectNotes, 'PROJECTNOTE')) {
      const title = field(note, 'Title') || 'Project note';
      const desc = field(note, 'Desc') ?? '';
      research.push({ title, body: `# ${title}\n\n${markup(desc)}` });
    }
  }

  const projectLines = [
    ...(project.title === undefined ? [] : [`Title: ${project.title}`]),
    ...(project.author === undefined ? [] : [`Author: ${project.author}`]),
    ...(project.wordTarget === undefined ? [] : [`Word target: ${project.wordTarget}`]),
    ...(project.wordTargetDeadline === undefined ? [] : [`Word target deadline: ${project.wordTargetDeadline}`]),
  ];
  if (projectLines.length > 0) research.push({ title: 'yWriter project', body: ['# yWriter project', ...projectLines].join('\n') });

  if (underlinedMarkup > 0) losses.push({ code: 'markup-underline', message: 'Underlined yWriter text kept its words but not its underline.', count: underlinedMarkup });
  if (unknownMarkup > 0) losses.push({ code: 'markup-tag', message: 'Unknown yWriter markup kept its words but not its formatting.', count: unknownMarkup });
  if (parts.length === 0 && codex.length === 0 && research.length === 0) return { ok: false, error: { kind: 'empty' } };
  return { ok: true, value: { project, parts, codex, research, losses } };
}
