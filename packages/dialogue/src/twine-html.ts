/**
 * Published Twine HTML and Twine archives — [dialogue-narrative.md §4 (Import)](../../../docs/architecture/dialogue-narrative.md).
 * The HTML is scanned as text and never handed to a script-capable parser; script and style bodies are skipped, not run.
 */

import type { TwineReadErrorCode, TwineReadResult, TwineStoryImport } from './import-twee.js';
import { planStoryInput, planTweeImport } from './twee-plan.js';
import type { Passage } from './twee-read.js';

/** Caps for one import: large enough for a long story, small enough that a hostile archive cannot hold the Worker. */
export const TWINE_LIMITS = Object.freeze({ inputChars: 5_000_000, stories: 50, passages: 2_000 } as const);

const HTML_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', copy: '©', reg: '®', trade: '™',
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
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

/**
 * Where one `<tag …>` sits: a self-closing tag (`close` is -1), a whole element up to the start of its closing tag, or an
 * opening tag that never ends or is never closed. The scan stops after an unterminated one.
 */
type TagBounds =
  | { readonly kind: 'element'; readonly open: number; readonly endOpen: number; readonly close: number }
  | { readonly kind: 'unterminated'; readonly open: number };

/** Every `<tag` opening in order, forward only; `skip` passes over offsets inside raw text. */
function* tagBounds(text: string, lower: string, tag: string, skip: (position: number) => boolean = () => false): Generator<TagBounds> {
  const needle = `<${tag}`;
  const closeNeedle = `</${tag}>`;
  const find = (what: string, from: number): number => {
    let found = lower.indexOf(what, from);
    while (found >= 0 && skip(found)) found = lower.indexOf(what, found + what.length);
    return found;
  };
  let at = 0;
  for (;;) {
    const open = find(needle, at);
    if (open < 0) return;
    at = open + needle.length;
    if (!/[\s>/]/.test(text[at] ?? '')) continue;
    const endOpen = tagEnd(text, open);
    if (endOpen < 0) {
      yield { kind: 'unterminated', open };
      return;
    }
    if (text.slice(Math.max(open, endOpen - 1), endOpen).includes('/')) {
      yield { kind: 'element', open, endOpen, close: -1 };
      at = endOpen + 1;
      continue;
    }
    const close = find(closeNeedle, endOpen + 1);
    if (close < 0) {
      yield { kind: 'unterminated', open };
      return;
    }
    yield { kind: 'element', open, endOpen, close };
    at = close + closeNeedle.length;
  }
}

interface RawTextRange {
  readonly start: number;
  readonly end: number;
}

/** The regions a browser treats as script/style raw text. Other Twine-looking markup inside them is text, never structure. */
function rawTextRanges(text: string, lower: string): RawTextRange[] {
  const ranges: RawTextRange[] = [];
  for (const tag of ['script', 'style']) {
    for (const bounds of tagBounds(text, lower, tag)) {
      if (bounds.kind === 'unterminated') ranges.push({ start: bounds.open, end: text.length });
      else if (bounds.close >= 0) ranges.push({ start: bounds.open, end: bounds.close + `</${tag}>`.length });
    }
  }
  const merged: RawTextRange[] = [];
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range.start <= last.end) merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    else merged.push(range);
  }
  return merged;
}

/** Forward-only element extraction for the fixed Twine tags. It never evaluates script or style bodies. */
function htmlElements(text: string, tag: string): HtmlElementSlice[] {
  const lower = text.toLowerCase();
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
  for (const bounds of tagBounds(text, lower, tag, inRaw)) {
    if (bounds.kind === 'unterminated') break;
    const { open, endOpen, close } = bounds;
    const attrs = parseAttributes(text.slice(open + tag.length + 1, endOpen));
    if (close < 0) out.push({ attrs, inner: '', from: open, to: endOpen + 1 });
    else out.push({ attrs, inner: text.slice(endOpen + 1, close), from: open, to: close + `</${tag}>`.length });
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

/** Reads one Twee file, one published Twine HTML story, or one Twine archive HTML. */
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
