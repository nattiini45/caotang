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
 * with. A heading is read, so `## Chapter XX` is still a placeholder where it stands.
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

/**
 * The parts of a body the sweep does not read: fenced code blocks (a line opening with three backticks or tildes, up to
 * three spaces in, to its closing fence or the end), inline code spans (a run of backticks to the next run of the same
 * length) and web addresses (`http://` or `https://` to the next whitespace). Read once per document, so every marker
 * is held to the same exclusions.
 */
export function excludedRanges(body: string): ExcludedRange[] {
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
      if (open === null) open = { at: offset, marker };
      else if (marker.charAt(0) === open.marker.charAt(0) && marker.length >= open.marker.length && rest === '') {
        fences.push([open.at, lineEnd]);
        open = null;
      }
    }
    if (newline < 0) break;
    offset = newline + 1;
  }
  if (open !== null) fences.push([open.at, body.length]);

  const ranges: [number, number][] = [...fences];
  const inFence = (index: number): boolean => fences.some(([from, to]) => index >= from && index < to);
  let i = 0;
  while (i < body.length) {
    if (inFence(i)) {
      const fence = fences.find(([from, to]) => i >= from && i < to);
      i = fence === undefined ? body.length : Math.max(i + 1, fence[1]);
      continue;
    }
    if (body.charAt(i) === '`') {
      let run = 1;
      while (body.charAt(i + run) === '`') run += 1;
      let j = i + run;
      let closed = -1;
      while (j < body.length && !inFence(j)) {
        if (body.charAt(j) === '`') {
          let close = 1;
          while (body.charAt(j + close) === '`') close += 1;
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
    if (body.startsWith('https://', i) || body.startsWith('http://', i)) {
      let end = i;
      while (end < body.length && !/\s/.test(body.charAt(end))) end += 1;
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
  enabled: true,
};
