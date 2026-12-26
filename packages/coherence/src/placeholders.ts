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
 * with. An inline code span ends with its paragraph and a scheme may be written in any capitals. A heading is read, so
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

function covered(ranges: readonly ExcludedRange[], index: number): boolean {
  return ranges.some(([from, to]) => index >= from && index < to);
}

/** A blank line: the newline at `index` ends a paragraph when the next line holds only spaces or tabs. */
function endsParagraph(body: string, index: number): boolean {
  let j = index + 1;
  while (j < body.length && (body.charAt(j) === ' ' || body.charAt(j) === '\t')) j += 1;
  if (body.charAt(j) === '\r') j += 1;
  return j < body.length && body.charAt(j) === '\n';
}

/** Whether an `http://` or `https://` address starts at `index`, whatever capitals its scheme uses. */
function startsWebAddress(body: string, index: number): boolean {
  const probe = body.slice(index, index + 8).toLowerCase();
  return probe.startsWith('http://') || probe.startsWith('https://');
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

/**
 * The parts of a body the sweep does not read: fenced code blocks (a line opening with three backticks or tildes, up to
 * three spaces in, to its closing fence or the end), inline code spans (a run of backticks to the next run of the same
 * length, ending at the paragraph's end at the latest) and web addresses (`http://` or `https://` in any capitals, to
 * the next whitespace). Read once per document in one linear pass, so every marker is held to the same exclusions.
 */
export function excludedRanges(body: string): ExcludedRange[] {
  const fences = fencedRanges(body);
  const ranges: [number, number][] = [...fences];
  let i = 0;
  let f = 0;
  while (i < body.length) {
    let current = fences[f];
    while (current !== undefined && current[1] <= i) {
      f += 1;
      current = fences[f];
    }
    if (current !== undefined && i >= current[0]) {
      i = current[1];
      continue;
    }
    // The inline scan stops at the next fence, so it never asks where the fences are for every character.
    const limit = current === undefined ? body.length : current[0];
    if (body.charAt(i) === '`') {
      let run = 1;
      while (i + run < limit && body.charAt(i + run) === '`') run += 1;
      let j = i + run;
      let closed = -1;
      while (j < limit) {
        const char = body.charAt(j);
        if (char === '\n' && endsParagraph(body, j)) break;
        if (char === '`') {
          let close = 1;
          while (j + close < limit && body.charAt(j + close) === '`') close += 1;
          if (close === run) {
            closed = j + close;
            break;
          }
          j += close;
          continue;
        }
        j += 1;
      }
      if (closed > 0) {
        ranges.push([i, closed]);
        i = closed;
        continue;
      }
      i += run;
      continue;
    }
    if (startsWebAddress(body, i)) {
      let end = i;
      while (end < limit && !/\s/.test(body.charAt(end))) end += 1;
      ranges.push([i, end]);
      i = end;
      continue;
    }
    i += 1;
  }
  return ranges;
}

/**
 * Every occurrence of a marker in `body`: literal, any capitals, at a word edge where the literal starts or ends with a
 * letter or digit, and outside `excluded` (computed from the body when it is left out).
 */
export function matchesOf(
  body: string,
  marker: PlaceholderMarker,
  excluded: readonly ExcludedRange[] = excludedRanges(body),
): number[] {
  const pattern = new RegExp(escapeLiteral(marker.match), 'giu');
  const needsLeft = WORD.test(codePointAt(marker.match, 0));
  const needsRight = WORD.test(codePointBefore(marker.match, marker.match.length));
  const found: number[] = [];
  for (const match of body.matchAll(pattern)) {
    const index = match.index ?? 0;
    const last = index + match[0].length - 1;
    if (covered(excluded, index) || covered(excluded, last)) continue;
    if (needsLeft && isWord(codePointBefore(body, index))) continue;
    if (needsRight && isWord(codePointAt(body, index + marker.match.length))) continue;
    found.push(index);
  }
  return found;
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
