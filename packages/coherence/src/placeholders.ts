/**
 * The declared placeholder list and the default compile sweep hook — [coherence.md §5.1](../../../docs/architecture/coherence.md),
 * [hooks.md §2](../../../docs/architecture/hooks.md).
 *
 * Every marker is declared data, matched literally (any capitals) at a word edge where it starts or ends with a letter or
 * digit, taking a whole code point and any combining marks with it. Nothing is inferred from prose and no model is
 * asked. The Findings check `draft.placeholders` and the default `export.before` hook both read this one list, so the
 * finding and the compile block can never name different words. To sweep a project for other words the writer adds a
 * Words or phrases hook in Settings › Hooks (hooks.md §5); changing the built-in list is a change to
 * `PLACEHOLDER_MARKERS` here.
 *
 * Fenced code blocks, inline code spans and web addresses are not read: a literal there is not prose the document leaves
 * with. An inline code span ends with its paragraph, heading or list item; a web address stops at whitespace, at its
 * Markdown destination or at an angle-bracket `>`; and a scheme may be written in any capitals. A heading is read, so
 * `## Chapter XX` is still a placeholder where it stands.
 */

import type { HookDraft } from '@caotang/bus';

/** What kind of unfinished text a marker stands for: something to confirm, a missing value, or an unfilled template field. */
export const PLACEHOLDER_KINDS = ['to-confirm', 'gap', 'template-field'] as const;
export type PlaceholderKind = (typeof PLACEHOLDER_KINDS)[number];

export interface PlaceholderMarker {
  /** Stable key, kebab-case, used in the finding's fact group. */
  readonly id: string;
  /** The literal text to look for, matched without regard to capitals. */
  readonly match: string;
  readonly kind: PlaceholderKind;
}

/**
 * The words and marks the sweep treats as placeholders, in the order a message lists them. Declared, closed data: add a
 * marker here and to the check's test fixtures together (coherence.md §5.1).
 */
export const PLACEHOLDER_MARKERS: readonly PlaceholderMarker[] = [
  { id: 'party-to-confirm', match: '[Party to confirm]', kind: 'to-confirm' },
  { id: 'ntd', match: 'NTD:', kind: 'to-confirm' },
  { id: 'todo', match: 'TODO', kind: 'to-confirm' },
  { id: 'tbd', match: 'TBD', kind: 'to-confirm' },
  { id: 'xx', match: 'XX', kind: 'gap' },
  { id: 'insert-field', match: '[insert', kind: 'template-field' },
  { id: 'blank-underline', match: '____', kind: 'template-field' },
];

export interface PlaceholderHit {
  readonly marker: PlaceholderMarker;
  /** Offset of the match in the original body text (UTF-16 units, the body projection's coordinates). */
  readonly index: number;
}

const WORD = /[\p{L}\p{N}]/u;
/** A combining mark belongs to the word it sits on, so an `e` followed by U+0301 leaves no word edge before a marker. */
const MARK = /\p{M}/u;

function escapeLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isHigh(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLow(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** The whole code point that ends at `index`, a surrogate pair or a single unit. */
function codePointBefore(text: string, index: number): string {
  if (index <= 0) return '';
  const size = isLow(text.charCodeAt(index - 1)) && index >= 2 && isHigh(text.charCodeAt(index - 2)) ? 2 : 1;
  return text.slice(index - size, index);
}

/** The whole code point that starts at `index`, a surrogate pair or a single unit. */
function codePointAt(text: string, index: number): string {
  const code = text.codePointAt(index);
  return code === undefined ? '' : String.fromCodePoint(code);
}

function isWord(part: string): boolean {
  return part !== '' && (WORD.test(part) || MARK.test(part));
}

/** A half-open range of the body, in body offsets, that the sweep does not read. */
export type ExcludedRange = readonly [from: number, to: number];

/** A blank line: the newline at `index` ends a paragraph when the next line holds only spaces or tabs. */
function endsParagraph(body: string, index: number): boolean {
  let j = index + 1;
  while (j < body.length && (body.charAt(j) === ' ' || body.charAt(j) === '\t')) j += 1;
  if (body.charAt(j) === '\r') j += 1;
  return j < body.length && body.charAt(j) === '\n';
}

const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
/** A Markdown list item: up to three spaces, a bullet or an ordered marker, then a space, a tab or the line's end. */
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

/** The line that starts at `index`, without its line ending. */
function lineAt(body: string, index: number): string {
  const newline = body.indexOf('\n', index);
  return body.slice(index, newline < 0 ? body.length : newline).replace(/\r$/, '');
}

/**
 * Whether an inline code span must not cross the newline at `index`: the next line is blank, opens an ATX heading or
 * opens a list item, or the line that just ended is itself an ATX heading. A heading or a list item is its own block,
 * with or without a blank line around it; a soft line break within one paragraph or one list item is no boundary.
 */
function endsBlock(body: string, index: number): boolean {
  const current = body.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  const next = lineAt(body, index + 1);
  return HEADING.test(lineAt(body, current)) || HEADING.test(next) || LIST_ITEM.test(next) || endsParagraph(body, index);
}

/** Whether the character at `index` is escaped: an odd run of backslashes sits right before it. */
function isEscapedAt(body: string, index: number): boolean {
  let backslashes = 0;
  for (let at = index - 1; at >= 0 && body.charAt(at) === '\\'; at -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

/** ASCII punctuation, the characters a Markdown backslash may escape. */
function isEscapable(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code >= 0x21 && code <= 0x2f) || (code >= 0x3a && code <= 0x40) || (code >= 0x5b && code <= 0x60) || (code >= 0x7b && code <= 0x7e);
}

/** Whether an `http://` or `https://` address starts at `index`, whatever capitals its scheme uses. */
function startsWebAddress(body: string, index: number): boolean {
  const probe = body.slice(index, index + 8).toLowerCase();
  return probe.startsWith('http://') || probe.startsWith('https://');
}

/**
 * Where the web address that starts at `index` ends. A backslash escapes the next character only when that character is
 * ASCII punctuation; a backslash before whitespace is not an escape, so a Markdown hard break (a backslash then a line
 * break) or a backslash and a space still ends the address at the whitespace. After that the address ends at the closing
 * parenthesis of a Markdown destination (parentheses balanced inside the address), or, in an angle-bracket destination
 * (a `<` right before the scheme), at the first unescaped `>` whatever parentheses it holds. Text after the delimiter is
 * prose again and is scanned like any other.
 */
function webAddressEnd(body: string, index: number, limit: number): number {
  const angled = index > 0 && body.charAt(index - 1) === '<';
  let depth = 0;
  let at = index;
  while (at < limit) {
    const char = body.charAt(at);
    if (/\s/.test(char)) break;
    if (char === '\\' && at + 1 < limit && isEscapable(body.charAt(at + 1))) {
      at += 2;
      continue;
    }
    if (angled) {
      if (char === '>') break;
    } else if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      if (depth === 0) break;
      depth -= 1;
    } else if (char === '>' && depth === 0) {
      break;
    }
    at += 1;
  }
  return at;
}

/**
 * The fenced code blocks of a body: a line opening with three backticks or tildes (up to three spaces in) to its closing
 * fence, or to the end when none closes it. A backtick opener's info string holds no backtick, so a line such as
 * ```TODO``` is an inline code span and not a fence.
 */
function fencedRanges(body: string): [number, number][] {
  const fences: [number, number][] = [];
  let open: { at: number; marker: string } | null = null;
  let offset = 0;
  while (offset <= body.length) {
    const newline = body.indexOf('\n', offset);
    const lineEnd = newline < 0 ? body.length : newline;
    const line = body.slice(offset, lineEnd).replace(/\r$/, '');
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? '';
      const rest = (fence[2] ?? '').trim();
      if (open === null) {
        if (marker.charAt(0) === '~' || !rest.includes('`')) open = { at: offset, marker };
      } else if (marker.charAt(0) === open.marker.charAt(0) && marker.length >= open.marker.length && rest === '') {
        fences.push([open.at, lineEnd]);
        open = null;
      }
    }
    if (newline < 0) break;
    offset = newline + 1;
  }
  if (open !== null) fences.push([open.at, body.length]);
  return fences;
}

/** One run of consecutive backticks in a body: where it starts and how many backticks it holds. */
interface BacktickRun {
  readonly start: number;
  readonly length: number;
}

/** The runs of consecutive backticks in `body` from `from` to `to`. */
function backtickRunsIn(body: string, from: number, to: number): BacktickRun[] {
  const runs: BacktickRun[] = [];
  let at = from;
  while (at < to) {
    if (body.charAt(at) === '`') {
      let length = 1;
      while (at + length < to && body.charAt(at + length) === '`') length += 1;
      runs.push({ start: at, length });
      at += length;
      continue;
    }
    at += 1;
  }
  return runs;
}

/**
 * Indexes one block's backtick runs in a reverse pass: for each run, the start of the next run of the same length in the
 * block, or nothing when none follows. An opener then finds its closer by lookup, so unmatched runs are never rescanned.
 */
function indexBlockRuns(runs: readonly BacktickRun[], next: Map<number, number>): void {
  const nearest = new Map<number, number>();
  const closers: (number | undefined)[] = [];
  for (let k = runs.length - 1; k >= 0; k -= 1) {
    const run = runs[k];
    if (run === undefined) continue;
    closers[k] = nearest.get(run.length);
    nearest.set(run.length, k);
  }
  for (let k = 0; k < runs.length; k += 1) {
    const run = runs[k];
    const closer = runs[closers[k] ?? -1];
    if (run !== undefined && closer !== undefined) next.set(run.start, closer.start);
  }
}

/**
 * For every backtick run outside the fences, the start of the next run of the same length in its own block (a blank
 * line, a heading or a list item ends the block): what an inline code span's opening run closes on. Runs inside a real
 * code span are found the same way whatever sits before them, so a backslash inside code stays literal.
 */
function nextBacktickClosers(body: string, fences: readonly ExcludedRange[]): Map<number, number> {
  const next = new Map<number, number>();
  let segmentStart = 0;
  for (const [fenceFrom, fenceTo] of [...fences, [body.length, body.length] as const]) {
    if (fenceFrom > segmentStart) {
      let blockStart = segmentStart;
      let at = segmentStart;
      while (at < fenceFrom) {
        if (body.charAt(at) === '\n' && endsBlock(body, at)) {
          indexBlockRuns(backtickRunsIn(body, blockStart, at), next);
          blockStart = at + 1;
        }
        at += 1;
      }
      indexBlockRuns(backtickRunsIn(body, blockStart, fenceFrom), next);
    }
    segmentStart = Math.max(segmentStart, fenceTo);
  }
  return next;
}

/**
 * The parts of a body the sweep does not read: fenced code blocks (a line opening with three backticks or tildes, up to
 * three spaces in, to its closing fence or the end), inline code spans (a run of backticks to the next run of the same
 * length in its block, ending at the end of its paragraph, heading or list item at the latest) and web addresses
 * (`http://` or `https://` in any capitals, to whitespace or the closing delimiter of a Markdown destination). The runs
 * are indexed by length in a reverse pass per block and every opening run, fence and address is walked once in document
 * order; the ranges come out sorted and disjoint, so a match lookup walks them with one cursor. A backtick escaped in
 * prose opens nothing; inside a real code span a backslash is literal, so a backtick after one still closes it.
 */
export function excludedRanges(body: string): ExcludedRange[] {
  const fences = fencedRanges(body);
  const closers = nextBacktickClosers(body, fences);
  const ranges: [number, number][] = [];
  let i = 0;
  let f = 0;
  while (i < body.length) {
    let current = fences[f];
    while (current !== undefined && current[1] <= i) {
      f += 1;
      current = fences[f];
    }
    if (current !== undefined && i >= current[0]) {
      ranges.push([i, current[1]]);
      i = current[1];
      continue;
    }
    // The inline scan stops at the next fence, so it never asks where the fences are for every character.
    const limit = current === undefined ? body.length : current[0];
    if (body.charAt(i) === '`') {
      let run = 1;
      while (i + run < limit && body.charAt(i + run) === '`') run += 1;
      const closer = isEscapedAt(body, i) ? undefined : closers.get(i);
      if (closer !== undefined) {
        const end = closer + run;
        ranges.push([i, end]);
        i = end;
        continue;
      }
      i += run;
      continue;
    }
    if (startsWebAddress(body, i)) {
      const end = webAddressEnd(body, i, limit);
      ranges.push([i, end]);
      i = end;
      continue;
    }
    i += 1;
  }
  return ranges;
}

/**
 * The offsets of a marker's valid matches in `body`, in order: literal, any capitals, at a word edge where the literal
 * starts or ends with a letter or digit, and outside `excluded`. `excluded` is sorted and disjoint (what
 * `excludedRanges` returns) and a cursor walks it once as the match offsets rise, so the work is linear in the matches
 * and the ranges, never one range scan per match.
 */
function* hitsOf(
  body: string,
  marker: PlaceholderMarker,
  excluded: readonly ExcludedRange[],
  needsLeft: boolean,
  needsRight: boolean,
): Generator<number> {
  const pattern = new RegExp(escapeLiteral(marker.match), 'giu');
  let cursor = 0;
  const isCovered = (offset: number): boolean => {
    let range = excluded[cursor];
    while (range !== undefined && range[1] <= offset) {
      cursor += 1;
      range = excluded[cursor];
    }
    return range !== undefined && offset >= range[0] && offset < range[1];
  };
  for (const match of body.matchAll(pattern)) {
    const index = match.index ?? 0;
    const last = index + match[0].length - 1;
    if (isCovered(index) || isCovered(last)) continue;
    if (needsLeft && isWord(codePointBefore(body, index))) continue;
    if (needsRight && isWord(codePointAt(body, index + marker.match.length))) continue;
    yield index;
  }
}

/**
 * The first occurrence of a marker in `body` outside `excluded` (computed from the body when it is left out), or
 * `undefined`: the scan stops at that match, so a document whose candidates are all inside code or a web address is
 * walked once.
 */
export function firstMatchOf(
  body: string,
  marker: PlaceholderMarker,
  excluded: readonly ExcludedRange[] = excludedRanges(body),
): number | undefined {
  const needsLeft = WORD.test(codePointAt(marker.match, 0));
  const needsRight = WORD.test(codePointBefore(marker.match, marker.match.length));
  for (const index of hitsOf(body, marker, excluded, needsLeft, needsRight)) return index;
  return undefined;
}

/** Every occurrence of a marker in `body`, under the same rules as `firstMatchOf`. */
export function matchesOf(
  body: string,
  marker: PlaceholderMarker,
  excluded: readonly ExcludedRange[] = excludedRanges(body),
): number[] {
  const needsLeft = WORD.test(codePointAt(marker.match, 0));
  const needsRight = WORD.test(codePointBefore(marker.match, marker.match.length));
  return [...hitsOf(body, marker, excluded, needsLeft, needsRight)];
}

/**
 * The default `export.before` hook: the placeholder sweep the Professional hall's starters ship (hooks.md §2). It names
 * `draft.placeholders` and blocks the compile while an open finding of warning severity or above is in the selected
 * documents; the writer overrides one compile with Compile anyway and can edit or delete the hook in Settings › Hooks.
 * `failClosed` is set because a selection over the scan guard's 20 documents cannot be swept in one synchronous pass: a
 * hook that could not run blocks the export, so placeholders are never let through without Compile anyway.
 */
export const PLACEHOLDER_SWEEP_HOOK: Omit<HookDraft, 'id'> = {
  name: 'No placeholders before compile',
  event: 'export.before',
  matcher: { issuedBy: 'any' },
  handler: {
    kind: 'check',
    check: { kind: 'coherence', checks: ['draft.placeholders'], severityAtLeast: 'warning' },
  },
  onBlock: 'block',
  failClosed: true,
  enabled: true,
};
