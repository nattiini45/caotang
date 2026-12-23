/**
 * One story's passages planned as one Ink container — [dialogue-narrative.md §4 (Import)](../../../docs/architecture/dialogue-narrative.md).
 * The shared `[[…]]` links become choices, SugarCube macros are read here and the other formats are stripped first
 * (`twee-formats.ts`); every passage becomes one knot.
 */

import type { ImportedContainer } from './import-ink.js';
import type { TweeImportPlan, TweeImportReport } from './import-twee.js';
import { isStrippedFormat, STRIPPERS, type Counts } from './twee-formats.js';
import { readTwee, type Passage, type StoryInput } from './twee-read.js';

type TweeReading = TweeImportReport['reading'];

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

/** Plans the import of one Twee 3 file. Pure: the same source gives the same plan. */
export function planTweeImport(source: string): TweeImportPlan {
  const warnings: string[] = [];
  return planStoryInput(readTwee(source, warnings), warnings);
}

/** A `StoryData` string field, trimmed, or null when it is absent or blank. */
function dataText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

export function planStoryInput(input: StoryInput, initialWarnings: readonly string[] = []): TweeImportPlan {
  const warnings: string[] = [...initialWarnings];
  const { passages, title, data } = input;

  const format = dataText(data.format);
  const formatVersion = dataText(data['format-version']);
  const formatName = format?.toLowerCase() ?? '';
  const sugarcube = formatName === 'sugarcube' && (formatVersion === null || formatVersion.startsWith('2'));
  const reading: TweeReading = sugarcube ? 'sugarcube-2' : isStrippedFormat(formatName) ? formatName : 'generic';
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

  const counts: Counts = { macros: 0, choices: 0, conditional: 0 };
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

interface PassageLink {
  readonly label: string;
  readonly target: string;
}

type Piece = { readonly kind: 'text'; readonly value: string } | { readonly kind: 'link'; readonly link: PassageLink } | { readonly kind: 'macro' };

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
  const stripped = isStrippedFormat(reading) ? STRIPPERS[reading](text, counts) : text;
  const pieces = scanPassage(stripped, counts, reading);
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
