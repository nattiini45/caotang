/**
 * Twee 3 import — [dialogue-narrative.md §4 (Import)](../../../docs/architecture/dialogue-narrative.md).
 *
 * A Twee file or published Twine HTML file is a container of passages; some link and macro syntax inside them
 * belongs to the story format that `StoryData` names. The shared `[[…]]` link syntax becomes Ink choices for
 * every format. SugarCube 2, Harlowe, Chapbook and Snowman logic is stripped by its own rules and counted;
 * a format the reader does not know keeps its own logic in the text rather than guessing.
 *
 * One story is one container whose Ink body holds one knot per passage. This is a plan, not a write: the
 * report is shown before the writer confirms, and `dialogue.importInk` writes the container.
 */

import type { ImportedContainer } from './import-ink.js';

export interface TweeImportReport {
  /** The `StoryData.format` the file names, or null when it names none. */
  readonly format: string | null;
  readonly formatVersion: string | null;
  /** The story format whose logic the reader stripped; `generic` when only the shared Twee link syntax is read. */
  readonly reading: 'sugarcube-2' | 'harlowe' | 'chapbook' | 'snowman' | 'generic';
  /** Passages that became knots. */
  readonly passages: number;
  readonly choices: number;
  /** Logic blocks removed by the story format's own stripper; SugarCube link setters included. */
  readonly strippedMacros: number;
  /** The names of the passages left out as scripts, styles and the format's own special passages. */
  readonly skippedSpecial: readonly string[];
  readonly warnings: readonly string[];
}

export interface TweeImportPlan {
  /** Null when the file holds no passage to import. */
  readonly container: ImportedContainer | null;
  readonly report: TweeImportReport;
}

/** One story read from a Twee file or a published Twine HTML file. */
export interface TwineStoryImport {
  /** A stable selection key inside one input (`story-0`, or the story's IFID when it has one). */
  readonly key: string;
  readonly title: string;
  readonly ifid: string | null;
  readonly format: string | null;
  readonly formatVersion: string | null;
  /** Story tags, kept as keywords by the commit. */
  readonly tags: readonly string[];
  /** The colour Twine gives a story tag, when the archive carries one. */
  readonly tagColors: Readonly<Record<string, string>>;
  /** Script and stylesheet blocks the reader skipped, by their title or fallback name. Their bodies are never run. */
  readonly scripts: readonly string[];
  readonly styles: readonly string[];
  readonly plan: TweeImportPlan;
}

export interface TwineImport {
  readonly input: 'twee' | 'html';
  /** True when the HTML held more than one `<tw-storydata>` story. */
  readonly archive: boolean;
  readonly stories: readonly TwineStoryImport[];
}

export type TwineReadErrorCode = 'too-large' | 'too-many-stories' | 'too-many-passages' | 'not-twine-html' | 'empty';
export type TwineReadResult = { readonly ok: true; readonly value: TwineImport } | { readonly ok: false; readonly error: { readonly code: TwineReadErrorCode; readonly message: string } };

/** Caps for one import: large enough for a long story, small enough that a hostile archive cannot hold the Worker. */
export const TWINE_LIMITS = Object.freeze({ inputChars: 5_000_000, stories: 50, passages: 2_000 } as const);

interface Passage {
  readonly name: string;
  readonly tags: readonly string[];
  readonly text: string;
  readonly hasMeta: boolean;
}

/** The passage names SugarCube 2 reserves for its own script, styling and page furniture. */
const SUGARCUBE_SPECIAL = new Set([
  'StoryInit', 'PassageReady', 'PassageDone', 'PassageHeader', 'PassageFooter', 'StoryBanner', 'StoryCaption',
  'StoryMenu', 'StorySubtitle', 'StoryAuthor', 'StoryDisplayTitle', 'StoryShare', 'StoryInterface',
]);
const SKIPPED_TAGS = ['script', 'stylesheet', 'Twine.image'];
const SUGARCUBE_SKIPPED_TAGS = ['widget', 'init'];
/** Macros whose body is not story text: code to drop, with the macros inside a silent body still counted. */
const CODE_BODY = new Set(['script', 'widget']);
const SILENT_BODY = new Set(['silently']);
const CONDITIONAL = new Set(['if', 'elseif', 'else']);

/** Words Ink reads as syntax, or as one of its built-in functions, so a knot cannot carry them as its name. */
const RESERVED = new Set([
  'END', 'DONE', 'function', 'VAR', 'CONST', 'LIST', 'EXTERNAL', 'INCLUDE', 'TODO', 'true', 'false', 'not', 'and', 'or', 'mod',
  'else', 'return', 'temp', 'ref', 'knot',
  'RANDOM', 'SEED_RANDOM', 'TURNS', 'TURNS_SINCE', 'CHOICE_COUNT', 'READ_COUNT', 'INT', 'FLOOR', 'FLOAT', 'POW', 'MIN', 'MAX',
  'LIST_VALUE', 'LIST_RANDOM', 'LIST_ALL', 'LIST_COUNT', 'LIST_MIN', 'LIST_MAX', 'LIST_INVERT',
]);
const LINE_KEYWORDS = ['TODO', 'VAR ', 'CONST ', 'LIST ', 'INCLUDE ', 'EXTERNAL '];

const TITLE_MAX = 200;

interface StoryInput {
  readonly passages: readonly Passage[];
  readonly title: string;
  readonly data: Record<string, unknown>;
}

/** Plans the import of one Twee 3 file. Pure: the same source gives the same plan. */
export function planTweeImport(source: string): TweeImportPlan {
  const warnings: string[] = [];
  return planStoryInput(readTwee(source, warnings), warnings);
}

function planStoryInput(input: StoryInput, initialWarnings: readonly string[] = []): TweeImportPlan {
  const warnings: string[] = [...initialWarnings];
  const { passages, title, data } = input;

  const format = typeof data.format === 'string' && data.format.trim() !== '' ? data.format.trim() : null;
  const formatVersion = typeof data['format-version'] === 'string' && data['format-version'].trim() !== '' ? data['format-version'].trim() : null;
  const formatName = format?.toLowerCase() ?? '';
  const sugarcube = formatName === 'sugarcube' && (formatVersion === null || formatVersion.startsWith('2'));
  const reading: TweeImportReport['reading'] = sugarcube ? 'sugarcube-2' : formatName === 'harlowe' ? 'harlowe' : formatName === 'chapbook' ? 'chapbook' : formatName === 'snowman' ? 'snowman' : 'generic';
  if (sugarcube && formatVersion === null) warnings.push('The story names SugarCube but no version; it was read as SugarCube 2.');

  const skippedTags = sugarcube ? [...SKIPPED_TAGS, ...SUGARCUBE_SKIPPED_TAGS] : SKIPPED_TAGS;
  const skippedSpecial: string[] = [];
  const kept: Passage[] = [];
  for (const passage of passages) {
    const special = passage.tags.some((tag) => skippedTags.includes(tag)) || (sugarcube && SUGARCUBE_SPECIAL.has(passage.name));
    if (special) skippedSpecial.push(passage.name);
    else kept.push(passage);
  }

  // Knot names are minted once for the whole story, so a link can name any of them.
  const used = new Set<string>();
  const knotNames = kept.map((passage) => mintKnotName(passage.name, used));
  const knotOf = new Map<string, string>();
  kept.forEach((passage, i) => {
    if (knotOf.has(passage.name)) warnings.push(`Two passages are named "${passage.name}". Links to that name go to the first.`);
    else knotOf.set(passage.name, knotNames[i] ?? '');
  });

  const counts = { macros: 0, choices: 0, conditional: 0 };
  const sections = kept.map((passage, i) => {
    const knot = knotNames[i] ?? '';
    const lines = [`=== ${knot} ===`];
    const label = passage.tags.length > 0 ? `${passage.name} [${passage.tags.join(' ')}]` : passage.name;
    if (knot !== passage.name || passage.tags.length > 0) lines.push(`// Twee passage: ${label.replace(/[\r\n]+/g, ' ')}`);
    const { prose, links } = readPassage(passage.text, reading, counts, warnings, passage.name);
    lines.push(...prose);
    for (const link of links) {
      const target = knotOf.get(link.target);
      if (target === undefined) {
        warnings.push(`In "${passage.name}", the link "${link.label}" goes to "${link.target}", which is not a passage. The choice ends the story.`);
      }
      lines.push(`+ [${escapeInk(link.label, true)}] -> ${target ?? 'END'}`);
      counts.choices += 1;
    }
    if (links.length === 0) lines.push('-> END');
    return lines.join('\n');
  });

  const entryName = [data.start, 'Start'].find((name): name is string => typeof name === 'string' && knotOf.has(name));
  if (typeof data.start === 'string' && data.start !== entryName) {
    warnings.push(
      `StoryData names "${data.start}" as the start, and no passage has that name. The story starts at ${entryName === undefined ? 'the first passage' : '"Start"'}.`,
    );
  }
  if (counts.conditional > 0) {
    warnings.push(`${counts.conditional} conditional tags (if, elseif, else) were stripped. The text in every branch is kept and now always shows.`);
  }
  if (kept.some((passage) => passage.hasMeta)) warnings.push('Passage positions and other metadata were not kept.');
  if (reading === 'generic') {
    warnings.push(
      format === null
        ? 'The story names no story format, so only the shared Twee link syntax is read.'
        : `This story uses ${[format, formatVersion].filter((part) => part !== null).join(' ')}, whose format-specific logic Caotang does not read. Shared Twee links are kept.`,
    );
    warnings.push("Macros written in the format's own syntax stay in the text and are not counted.");
  }

  const report: TweeImportReport = {
    format,
    formatVersion,
    reading,
    passages: kept.length,
    choices: counts.choices,
    strippedMacros: counts.macros,
    skippedSpecial,
    warnings,
  };
  if (kept.length === 0) return { container: null, report };

  const entry = entryName === undefined ? knotNames[0] : knotOf.get(entryName);
  const body = [`-> ${entry ?? ''}`, '', sections.join('\n\n')].join('\n') + '\n';
  const container: ImportedContainer = { title: titleOf(title, kept[0]?.name), knots: knotNames, body };
  return { container, report };
}

/** The report as the sentences the writer reads before confirming, in the order the dialog lists them. */
export function describeTweeReport(report: TweeImportReport): string[] {
  const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const read = report.reading === 'sugarcube-2' ? 'SugarCube 2' : [report.format ?? 'No story format', report.formatVersion].filter((p) => p !== null).join(' ');
  const lines = [
    `Story format: ${read}${report.reading === 'generic' ? ' (shared links only)' : ''}.`,
    `${plural(report.passages, 'passage')} will become knots, with ${plural(report.choices, 'choice')}.`,
  ];
  lines.push(
    `${report.strippedMacros} logic ${report.strippedMacros === 1 ? 'block' : 'blocks'} stripped — Twine story formats are programming environments.`,
  );
  lines.push(
    report.skippedSpecial.length === 0
      ? 'No script, style or special passage was skipped.'
      : `${plural(report.skippedSpecial.length, 'special passage')} skipped: ${report.skippedSpecial.join(', ')}.`,
  );
  return lines;
}

/* ------------------------------------------------------------------ *
 * Published Twine HTML and archives.
 * ------------------------------------------------------------------ */

const HTML_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', copy: '©', reg: '®', trade: '™',
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return Object.hasOwn(HTML_ENTITIES, body) ? (HTML_ENTITIES[body] ?? whole) : whole;
  });
}

function tagEnd(text: string, open: number): number {
  let quote = '';
  for (let i = open; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (quote !== '') {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i;
  }
  return -1;
}

interface HtmlElementSlice {
  readonly attrs: ReadonlyMap<string, string>;
  readonly inner: string;
  readonly from: number;
  readonly to: number;
}

function parseAttributes(text: string): ReadonlyMap<string, string> {
  const attrs = new Map<string, string>();
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /[\s/]/.test(text[i] ?? '')) i += 1;
    const start = i;
    while (i < text.length && /[^\s=/>]/.test(text[i] ?? '')) i += 1;
    if (i === start) break;
    const name = text.slice(start, i).toLowerCase();
    while (i < text.length && /\s/.test(text[i] ?? '')) i += 1;
    let value = '';
    if (text[i] === '=') {
      i += 1;
      while (i < text.length && /\s/.test(text[i] ?? '')) i += 1;
      const quote = text[i] ?? '';
      if (quote === '"' || quote === "'") {
        const close = text.indexOf(quote, i + 1);
        value = close < 0 ? text.slice(i + 1) : text.slice(i + 1, close);
        i = close < 0 ? text.length : close + 1;
      } else {
        const startValue = i;
        while (i < text.length && /[^\s>]/.test(text[i] ?? '')) i += 1;
        value = text.slice(startValue, i);
      }
    }
    if (!attrs.has(name)) attrs.set(name, decodeHtmlEntities(value));
  }
  return attrs;
}

interface RawTextRange {
  readonly start: number;
  readonly end: number;
}

/** The regions a browser treats as script/style raw text. Other Twine-looking markup inside them is text, never structure. */
function rawTextRanges(text: string, lower: string): RawTextRange[] {
  const ranges: RawTextRange[] = [];
  for (const tag of ['script', 'style']) {
    const needle = `<${tag}`;
    const closeNeedle = `</${tag}>`;
    let at = 0;
    for (;;) {
      const open = lower.indexOf(needle, at);
      if (open < 0) break;
      const next = text[open + needle.length] ?? '';
      if (!/[\s>/]/.test(next)) {
        at = open + needle.length;
        continue;
      }
      const endOpen = tagEnd(text, open);
      if (endOpen < 0) {
        ranges.push({ start: open, end: text.length });
        break;
      }
      const selfClosing = text.slice(Math.max(open, endOpen - 1), endOpen).includes('/');
      if (selfClosing) {
        at = endOpen + 1;
        continue;
      }
      const close = lower.indexOf(closeNeedle, endOpen + 1);
      if (close < 0) {
        ranges.push({ start: open, end: text.length });
        break;
      }
      const end = close + closeNeedle.length;
      ranges.push({ start: open, end });
      at = end;
    }
  }
  const sorted = ranges.sort((a, b) => a.start - b.start);
  const merged: RawTextRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.start <= last.end) merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    else merged.push(range);
  }
  return merged;
}

/** Forward-only element extraction for the fixed Twine tags. It never evaluates script or style bodies. */
function htmlElements(text: string, tag: string): HtmlElementSlice[] {
  const lower = text.toLowerCase();
  const needle = `<${tag}`;
  const closeNeedle = `</${tag}>`;
  const raw = tag === 'script' || tag === 'style' ? [] : rawTextRanges(text, lower);
  const inRaw = (position: number): boolean => {
    let low = 0;
    let high = raw.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const range = raw[middle];
      if (range === undefined) return false;
      if (position < range.start) high = middle;
      else if (position >= range.end) low = middle + 1;
      else return true;
    }
    return false;
  };
  const out: HtmlElementSlice[] = [];
  let at = 0;
  for (;;) {
    let open = lower.indexOf(needle, at);
    while (open >= 0 && inRaw(open)) open = lower.indexOf(needle, open + needle.length);
    if (open < 0) break;
    const next = text[open + needle.length] ?? '';
    if (!/[\s>/]/.test(next)) {
      at = open + needle.length;
      continue;
    }
    const endOpen = tagEnd(text, open);
    if (endOpen < 0) break;
    const selfClosing = text.slice(Math.max(open, endOpen - 1), endOpen).includes('/');
    if (selfClosing) {
      out.push({ attrs: parseAttributes(text.slice(open + needle.length, endOpen)), inner: '', from: open, to: endOpen + 1 });
      at = endOpen + 1;
      continue;
    }
    let close = lower.indexOf(closeNeedle, endOpen + 1);
    while (close >= 0 && inRaw(close)) close = lower.indexOf(closeNeedle, close + closeNeedle.length);
    if (close < 0) break;
    out.push({
      attrs: parseAttributes(text.slice(open + needle.length, endOpen)),
      inner: text.slice(endOpen + 1, close),
      from: open,
      to: close + closeNeedle.length,
    });
    at = close + closeNeedle.length;
  }
  return out;
}

/** Blanks script and stylesheet bodies without moving offsets, so extraction never reads markup inside them as story structure. */
function maskRawText(text: string): string {
  const ranges: { start: number; end: number }[] = [];
  for (const tag of ['script', 'style']) {
    for (const element of htmlElements(text, tag)) {
      if (element.inner === '') continue;
      const end = element.to - `</${tag}>`.length;
      ranges.push({ start: end - element.inner.length, end });
    }
  }
  ranges.sort((a, b) => a.start - b.start);
  let out = '';
  let at = 0;
  for (const range of ranges) {
    if (range.start < at) continue;
    out += text.slice(at, range.start) + ' '.repeat(range.end - range.start);
    at = range.end;
  }
  return out + text.slice(at);
}

function failTwine(code: TwineReadErrorCode, message: string): TwineReadResult {
  return { ok: false, error: { code, message } };
}

const TWINE_TAG_COLOURS: Record<string, string> = {
  red: '#ff0000', orange: '#ffa500', yellow: '#ffff00', green: '#008000', blue: '#0000ff', purple: '#800080', pink: '#ffc0cb', gray: '#808080', grey: '#808080',
};

function twineTagColour(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed;
  return Object.hasOwn(TWINE_TAG_COLOURS, trimmed) ? (TWINE_TAG_COLOURS[trimmed] ?? '#808080') : '#808080';
}

function storyOfHtml(story: HtmlElementSlice, index: number): TwineStoryImport | { readonly error: TwineReadErrorCode; readonly message: string } {
  const attrs = story.attrs;
  const warnings: string[] = [];
  const passages: Passage[] = [];
  const structural = maskRawText(story.inner);
  const passageElements = htmlElements(structural, 'tw-passagedata');
  if (passageElements.length > TWINE_LIMITS.passages) {
    return { error: 'too-many-passages', message: `The story has ${passageElements.length} passages; the limit is ${TWINE_LIMITS.passages}.` };
  }
  const byPid = new Map<string, string>();
  for (const passageElement of passageElements) {
    const passageAttrs = passageElement.attrs;
    const name = (passageAttrs.get('name') ?? '').trim();
    if (name === '') {
      warnings.push('A passage with no name was skipped.');
      continue;
    }
    const pid = passageAttrs.get('pid') ?? '';
    if (pid !== '' && !byPid.has(pid)) byPid.set(pid, name);
    passages.push({
      name,
      tags: (passageAttrs.get('tags') ?? '').split(/\s+/).filter((tag) => tag !== ''),
      text: decodeHtmlEntities(passageElement.inner),
      hasMeta: passageAttrs.get('position') !== undefined || passageAttrs.get('size') !== undefined,
    });
  }
  const startName = byPid.get(attrs.get('startnode') ?? '');
  const data: Record<string, unknown> = {
    ...(attrs.get('format') !== undefined ? { format: attrs.get('format') } : {}),
    ...(attrs.get('format-version') !== undefined ? { 'format-version': attrs.get('format-version') } : {}),
    ...(startName !== undefined ? { start: startName } : {}),
    ...(attrs.get('ifid') !== undefined ? { ifid: attrs.get('ifid') } : {}),
  };
  const tagColors: Record<string, string> = Object.create(null) as Record<string, string>;
  const tags: string[] = [];
  let tagsCapped = false;
  const addStoryTag = (raw: string): void => {
    const name = raw.trim();
    if (name === '' || tags.includes(name)) return;
    if ([...name].length > 64) {
      warnings.push(`The story tag "${[...name].slice(0, 40).join('')}…" is longer than 64 characters and was not kept.`);
      return;
    }
    if (tags.length >= 32) {
      if (!tagsCapped) warnings.push('The story has more than 32 tags; the rest were not kept.');
      tagsCapped = true;
      return;
    }
    tags.push(name);
  };
  for (const tag of (attrs.get('tags') ?? '').split(/\s+/)) addStoryTag(tag);
  // `<tw-tag>` is not a story tag: it gives the colour the editor assigned a passage tag.
  for (const tagElement of htmlElements(structural, 'tw-tag')) {
    const name = (tagElement.attrs.get('name') ?? '').trim();
    if (name === '') continue;
    const color = (tagElement.attrs.get('color') ?? '').trim();
    if (color !== '') tagColors[name] = twineTagColour(color);
  }
  const namedBlocks = (tag: string, fallback: string): string[] =>
    htmlElements(story.inner, tag).map((element, blockIndex) => ((element.attrs.get('title') ?? element.attrs.get('id') ?? '').trim()) || `${fallback} ${blockIndex + 1}`);
  const scripts = namedBlocks('script', 'Script');
  const styles = namedBlocks('style', 'Stylesheet');
  const title = (attrs.get('name') ?? '').trim() || `Story ${index + 1}`;
  const ifid = (attrs.get('ifid') ?? '').trim() || null;
  const plan = planStoryInput({ passages, title, data }, warnings);
  return {
    key: ifid ?? `story-${index}`,
    title,
    ifid,
    format: typeof data['format'] === 'string' ? data['format'] : null,
    formatVersion: typeof data['format-version'] === 'string' ? data['format-version'] : null,
    tags,
    tagColors,
    scripts,
    styles,
    plan,
  };
}

/**
 * Reads one Twee file, one published Twine HTML story, or one Twine archive HTML. The HTML is scanned as text
 * and never handed to a script-capable parser; script and style bodies are skipped, not run.
 */
export function readTwineImport(source: string, fileName: string): TwineReadResult {
  if (source.length === 0) return failTwine('empty', 'The file is empty.');
  if (source.length > TWINE_LIMITS.inputChars) return failTwine('too-large', `The file is ${source.length} characters; the limit is ${TWINE_LIMITS.inputChars}.`);
  const htmlInput = /\.html?$/i.test(fileName) || /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(source);
  if (!htmlInput) {
    const headers = source.split(/\r\n|\r|\n/).filter((line) => line.startsWith('::'));
    const specialHeaders = headers.filter((line) => /^::\s*(?:StoryTitle|StoryData)(?:\s|$)/.test(line)).length;
    if (headers.length - specialHeaders > TWINE_LIMITS.passages) return failTwine('too-many-passages', `The story has more than ${TWINE_LIMITS.passages} passages; the limit is ${TWINE_LIMITS.passages}.`);
    const plan = planTweeImport(source);
    if (plan.report.passages > TWINE_LIMITS.passages) return failTwine('too-many-passages', `The story has ${plan.report.passages} passages; the limit is ${TWINE_LIMITS.passages}.`);
    const title = plan.container?.title ?? fileName.replace(/\.[^.]*$/, '');
    return {
      ok: true,
      value: {
        input: 'twee',
        archive: false,
        stories: [{ key: 'story-0', title, ifid: null, format: plan.report.format, formatVersion: plan.report.formatVersion, tags: [], tagColors: {}, scripts: [], styles: [], plan }],
      },
    };
  }
  const storyElements = htmlElements(source, 'tw-storydata');
  if (storyElements.length === 0) return failTwine('not-twine-html', 'The HTML holds no <tw-storydata> story.');
  if (storyElements.length > TWINE_LIMITS.stories) return failTwine('too-many-stories', `The archive holds ${storyElements.length} stories; the limit is ${TWINE_LIMITS.stories}.`);
  const stories: TwineStoryImport[] = [];
  const keys = new Set<string>();
  for (const [index, element] of storyElements.entries()) {
    const story = storyOfHtml(element, index);
    if ('error' in story) return failTwine(story.error, story.message);
    let key = story.key;
    let suffix = index;
    while (keys.has(key)) {
      key = `${story.key}-${suffix}`;
      suffix += 1;
    }
    keys.add(key);
    stories.push({ ...story, key });
  }
  return { ok: true, value: { input: 'html', archive: stories.length > 1, stories } };
}

/* ------------------------------------------------------------------ *
 * The Twee 3 container.
 * ------------------------------------------------------------------ */

function readTwee(source: string, warnings: string[]): { passages: Passage[]; title: string; data: Record<string, unknown> } {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const raw: { header: string; body: string[] }[] = [];
  let above = false;
  for (const line of lines) {
    if (line.startsWith('::')) raw.push({ header: line.slice(2), body: [] });
    else if (raw.length > 0) raw[raw.length - 1]?.body.push(line);
    else if (line.trim() !== '') above = true;
  }
  if (above) warnings.push('Text above the first passage header was not imported.');

  const passages: Passage[] = [];
  let title = '';
  let data: Record<string, unknown> = {};
  for (const { header, body } of raw) {
    while (body.length > 0 && (body[body.length - 1] ?? '').trim() === '') body.pop();
    const text = body.join('\n');
    const head = readHeader(header, warnings);
    if (head.name === 'StoryTitle') title = text.trim();
    else if (head.name === 'StoryData') {
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
        else warnings.push('StoryData is not a JSON object and was ignored.');
      } catch {
        warnings.push('StoryData is not valid JSON and was ignored, so the story format is unknown.');
      }
    } else passages.push({ name: head.name, tags: head.tags, text, hasMeta: head.hasMeta });
  }
  return { passages, title, data };
}

/** Decodes the Twee escapes: a backslash before `[`, `]`, `{`, `}` or `\` gives that character. */
function unescapeTwee(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    const next = text[i + 1] ?? '';
    if (ch === '\\' && '[]{}\\'.includes(next) && next !== '') {
      out += next;
      i += 1;
    } else out += ch;
  }
  return out;
}

/** The index of the first `target` in `text` from `from` that no backslash escapes, or -1. */
function indexUnescaped(text: string, target: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === target) return i;
  }
  return -1;
}

/**
 * A header is a name, then an optional `[tags]`, then an optional `{json}`. A line that does not read
 * that way (an unescaped bracket in the name, a tag block never closed) is not split: the whole line is
 * the name, and a warning says so.
 */
function readHeader(header: string, warnings: string[]): { name: string; tags: string[]; hasMeta: boolean } {
  const open = Math.min(...['[', '{'].map((ch) => indexUnescaped(header, ch, 0)).map((i) => (i < 0 ? header.length : i)));
  let name = header.slice(0, open);
  let rest = header.slice(open).trim();
  let tags: string[] = [];
  let hasMeta = false;
  let ok = !hasUnescaped(name, ']}');
  if (ok && rest.startsWith('[')) {
    const close = indexUnescaped(rest, ']', 1);
    if (close < 0) ok = false;
    else {
      tags = unescapeTwee(rest.slice(1, close)).split(/\s+/).filter((tag) => tag !== '');
      rest = rest.slice(close + 1).trim();
    }
  }
  if (ok && rest !== '') {
    ok = rest.startsWith('{') && rest.endsWith('}');
    hasMeta = ok;
  }
  if (!ok) {
    name = header;
    tags = [];
    hasMeta = false;
    warnings.push(`The header ":: ${header.trim()}" has a bracket that is not escaped, so the whole line is the passage name. Escape [ ] { } with a backslash.`);
  }
  return { name: unescapeTwee(name.trim()), tags, hasMeta };
}

function hasUnescaped(text: string, chars: string): boolean {
  return [...chars].some((ch) => indexUnescaped(text, ch, 0) >= 0);
}

/* ------------------------------------------------------------------ *
 * A passage's text: links and macros.
 * ------------------------------------------------------------------ */

interface PassageLink {
  readonly label: string;
  readonly target: string;
}

type Piece = { readonly kind: 'text'; readonly value: string } | { readonly kind: 'link'; readonly link: PassageLink } | { readonly kind: 'macro' };

interface Counts {
  macros: number;
  choices: number;
  conditional: number;
}

type TweeReading = TweeImportReport['reading'];

function matchingDelimiter(text: string, open: number, left: string, right: string): number {
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (quote !== '') {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === left) depth += 1;
    else if (ch === right) {
      depth -= 1;
      if (depth === 0) return i;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

function splitHarloweArguments(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote !== '') {
      if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

/** The exact string literal an argument is made of, or null for any expression the import cannot know statically. */
function harloweStringLiteral(argument: string | undefined): string | null {
  const text = argument?.trim() ?? '';
  const quote = text[0] ?? '';
  if ((quote !== '"' && quote !== "'") || text.length < 2) return null;
  let value = '';
  let escaped = false;
  for (let i = 1; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (escaped) {
      value += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === quote) return i === text.length - 1 ? value : null;
    value += ch;
  }
  return null;
}

/** Matches a Harlowe hook while treating apostrophes in ordinary hook prose as prose. Quotes only delimit strings inside nested macro expressions. */
function matchingHookEnd(text: string, open: number): number {
  let depth = 0;
  let parens = 0;
  let quote = '';
  let escaped = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote !== '') {
      if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (parens > 0 && (ch === '"' || ch === "'")) {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parens += 1;
      continue;
    }
    if (ch === ')') {
      parens = Math.max(0, parens - 1);
      continue;
    }
    if (parens > 0) continue;
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/** Harlowe macro names whose removal cannot be confused with ordinary prose such as "(today: rain)". */
const HARLOWE_MACROS = new Set([
  'set', 'put', 'move', 'print', 'display', 'if', 'else-if', 'elseif', 'unless', 'else', 'for',
  'link', 'link-goto', 'link-replace', 'link-reveal', 'link-rerun', 'link-repeat', 'link-undo',
  'click', 'click-goto', 'click-replace', 'click-append', 'click-prepend', 'click-rerun', 'mouseover', 'mouseout',
  'goto', 'go-to', 'live', 'stop', 'event', 'transition', 'transition-time', 'verbatim', 'prompt', 'confirm', 'alert',
  'reload', 'scroll', 'open-url', 'save-game', 'load-game', 'delete-game', 'textstyle', 'align', 'background', 'color', 'colour', 'font', 'hover-style',
]);

function stripHarlowe(text: string, counts: Counts): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '(') {
      out += text[i];
      i += 1;
      continue;
    }
    const close = matchingDelimiter(text, i, '(', ')');
    if (close < 0) {
      out += text.slice(i);
      break;
    }
    const inner = text.slice(i + 1, close);
    const colon = inner.indexOf(':');
    if (colon < 0) {
      out += text.slice(i, close + 1);
      i = close + 1;
      continue;
    }
    const name = inner.slice(0, colon).trim().toLowerCase();
    if (!HARLOWE_MACROS.has(name)) {
      out += text.slice(i, close + 1);
      i = close + 1;
      continue;
    }
    const args = inner.slice(colon + 1);
    let after = close + 1;
    while (/\s/.test(text[after] ?? '')) after += 1;
    let hook: string | undefined;
    if (text[after] === '[' && text[after + 1] !== '[') {
      const endHook = matchingHookEnd(text, after);
      if (endHook >= 0) {
        hook = text.slice(after + 1, endHook);
        after = endHook + 1;
      }
    }
    const linkMacro = name === 'link-goto' || name === 'click-goto' || name === 'goto';
    let converted = false;
    if (linkMacro) {
      const parts = splitHarloweArguments(args);
      const targetLiteral = harloweStringLiteral(parts[parts.length - 1]);
      const target = targetLiteral?.trim() ?? '';
      const clean = (value: string): string => value.replaceAll('[', '').replaceAll(']', '').replaceAll('\n', ' ').replace(/\s+/g, ' ').trim();
      const hookLabel = hook === undefined ? '' : clean(stripHarlowe(hook, counts));
      if (targetLiteral !== null && target !== '') {
        const labelLiteral = harloweStringLiteral(parts[0]);
        const label = clean((parts.length > 1 ? labelLiteral : null) ?? target);
        out += `[[${hookLabel || label}->${clean(target)}]]`;
        converted = true;
      } else if (hook !== undefined) out += stripHarlowe(hook, counts);
    } else if (hook !== undefined) out += stripHarlowe(hook, counts);
    // A converted link-goto is a choice rather than a stripped block; every other macro loses scripted behaviour and counts.
    if (!converted || name !== 'link-goto') counts.macros += 1;
    i = after;
  }
  return out;
}

function stripChapbook(text: string, counts: Counts): string {
  const lines = text.split('\n');
  const separator = lines.findIndex((line) => line.trim() === '--');
  let rest = text;
  if (separator >= 0) {
    counts.macros += lines.slice(0, separator).filter((line) => line.trim() !== '').length;
    rest = lines.slice(separator + 1).join('\n');
  }
  let out = '';
  let i = 0;
  while (i < rest.length) {
    if (rest[i] === '{') {
      const close = rest.indexOf('}', i + 1);
      if (close < 0) {
        out += rest.slice(i);
        break;
      }
      counts.macros += 1;
      i = close + 1;
      continue;
    }
    out += rest[i];
    i += 1;
  }
  const kept: string[] = [];
  for (const line of out.split('\n')) {
    if (/^\s*\[[^\]]+\]\s*$/.test(line)) counts.macros += 1;
    else kept.push(line);
  }
  return kept.join('\n');
}

function stripSnowman(text: string, counts: Counts): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('<%', i);
    if (open < 0) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, open);
    const close = text.indexOf('%>', open + 2);
    counts.macros += 1;
    i = close < 0 ? text.length : close + 2;
  }
  return out;
}

function preparePassage(text: string, reading: TweeReading, counts: Counts): string {
  if (reading === 'harlowe') return stripHarlowe(text, counts);
  if (reading === 'chapbook') return stripChapbook(text, counts);
  if (reading === 'snowman') return stripSnowman(text, counts);
  return text;
}

/** Splits a passage into text, links and removed macros, counting what it removes. Scans; no pattern runs over the text. */
function scanPassage(text: string, counts: Counts, reading: TweeReading, countOnly = false): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  let i = 0;
  const flush = (to: number): void => {
    if (to > from && !countOnly) pieces.push({ kind: 'text', value: text.slice(from, to) });
  };
  while (i < text.length) {
    if (reading === 'sugarcube-2' && text.startsWith('<<', i)) {
      const end = text.indexOf('>>', i + 2);
      if (end >= 0) {
        flush(i);
        const inner = text.slice(i + 2, end);
        const closing = inner.startsWith('/');
        const name = (closing ? inner.slice(1) : inner).split(/\s/, 1)[0] ?? '';
        i = end + 2;
        if (!closing) {
          counts.macros += 1;
          if (CONDITIONAL.has(name)) counts.conditional += 1;
          if (CODE_BODY.has(name) || SILENT_BODY.has(name)) {
            const close = text.indexOf(`<</${name}>>`, i);
            const bodyEnd = close < 0 ? text.length : close;
            // A silent body is logic made of macros, and each counts. A script or widget body is code.
            if (SILENT_BODY.has(name)) scanPassage(text.slice(i, bodyEnd), counts, reading, true);
            i = close < 0 ? text.length : close + `<</${name}>>`.length;
          }
        }
        from = i;
        if (!countOnly) pieces.push({ kind: 'macro' });
        continue;
      }
    }
    if (text.startsWith('[[', i)) {
      const end = text.indexOf(']]', i + 2);
      const inner = end < 0 ? '' : text.slice(i + 2, end);
      if (end >= 0 && inner !== '' && !inner.includes('\n')) {
        const setter = inner.indexOf('][');
        if (setter >= 0 && reading !== 'sugarcube-2') {
          i += 1;
          continue;
        }
        flush(i);
        if (setter >= 0) counts.macros += 1;
        const link = splitLink(setter < 0 ? inner : inner.slice(0, setter));
        if (!countOnly) pieces.push({ kind: 'link', link });
        i = end + 2;
        from = i;
        continue;
      }
    }
    i += 1;
  }
  flush(text.length);
  return pieces;
}

/** SugarCube's link forms: the rightmost `->`, else the leftmost `<-`, else the first `|`, else the target alone. */
function splitLink(inner: string): PassageLink {
  const right = inner.lastIndexOf('->');
  if (right >= 0) return { label: inner.slice(0, right).trim(), target: inner.slice(right + 2).trim() };
  const left = inner.indexOf('<-');
  if (left >= 0) return { label: inner.slice(left + 2).trim(), target: inner.slice(0, left).trim() };
  const bar = inner.indexOf('|');
  if (bar >= 0) return { label: inner.slice(0, bar).trim(), target: inner.slice(bar + 1).trim() };
  return { label: inner.trim(), target: inner.trim() };
}

/**
 * One passage's prose lines (already Ink-safe) and its links in order. A line that held only links and macros
 * is dropped, and a link inside a sentence leaves its text in the sentence while the choice follows.
 */
function readPassage(text: string, reading: TweeReading, counts: Counts, warnings: string[], name: string): { prose: string[]; links: PassageLink[] } {
  const pieces = scanPassage(preparePassage(text, reading, counts), counts, reading);
  const lines: { full: string; plain: string; marked: boolean }[] = [{ full: '', plain: '', marked: false }];
  const links: PassageLink[] = [];
  for (const piece of pieces) {
    const line = lines[lines.length - 1];
    if (line === undefined) continue;
    if (piece.kind === 'macro') line.marked = true;
    else if (piece.kind === 'link') {
      line.marked = true;
      line.full += piece.link.label;
      if (piece.link.target === '') warnings.push(`In "${name}", a link names no passage and was dropped.`);
      else links.push({ label: piece.link.label === '' ? piece.link.target : piece.link.label, target: piece.link.target });
    } else {
      const parts = piece.value.split('\n');
      parts.forEach((part, k) => {
        if (k > 0) lines.push({ full: '', plain: '', marked: false });
        const current = lines[lines.length - 1];
        if (current === undefined) return;
        current.full += part;
        current.plain += part;
      });
    }
  }
  const prose: string[] = [];
  for (const line of lines) {
    const plain = line.plain.trim();
    const full = line.full.trim();
    // A link read as a choice is not prose, so its line is dropped. When links are only reduced to text, that text is the prose.
    if (plain === '' && line.marked) continue;
    if (full === '') {
      if (prose.length > 0 && prose[prose.length - 1] !== '') prose.push('');
      continue;
    }
    prose.push(escapeInk(full, false));
  }
  while (prose.length > 0 && prose[prose.length - 1] === '') prose.pop();
  return { prose, links };
}

/* ------------------------------------------------------------------ *
 * Ink.
 * ------------------------------------------------------------------ */

/**
 * Backslash-escapes what Ink would read as syntax in a line of prose, or in a choice label when `label` is set. Ink strips comments
 * before it reads escapes, so `//` and `/*` are broken with an empty expression, `/{""}/`, which prints as `//`.
 */
function escapeInk(text: string, label: boolean): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    const next = text[i + 1] ?? '';
    const syntax =
      ch === '\\' || ch === '{' || ch === '}' || ch === '|' || ch === '#' || (label && (ch === '[' || ch === ']')) ||
      (ch === '-' && next === '>') || (ch === '<' && (next === '-' || next === '>'));
    if (ch === '/' && (next === '/' || next === '*')) out += '/{""}';
    else out += syntax ? `\\${ch}` : ch;
  }
  if (!label && (/^[*+\-=~>]/.test(out) || LINE_KEYWORDS.some((keyword) => out.startsWith(keyword)))) out = `\\${out}`;
  return out;
}

/** A valid, unused Ink knot name for a passage name: letters, digits and underscores, never a keyword. */
function mintKnotName(passageName: string, used: Set<string>): string {
  let base = trimUnderscores(passageName.normalize('NFKD').replace(/[^\p{L}\p{N}_]+/gu, '_'));
  if (base === '') base = 'passage';
  else if (/^\p{N}/u.test(base) || RESERVED.has(base)) base = `p_${base}`;
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
  used.add(name);
  return name;
}

function trimUnderscores(text: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && text[from] === '_') from += 1;
  while (to > from && text[to - 1] === '_') to -= 1;
  return text.slice(from, to);
}

function titleOf(title: string, firstPassage: string | undefined): string {
  const named = title.split('\n', 1)[0]?.trim() ?? '';
  return (named !== '' ? named : firstPassage ?? 'Imported Twee story').slice(0, TITLE_MAX);
}
