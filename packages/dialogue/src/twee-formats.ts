/**
 * The story formats' own logic, stripped and counted before the shared Twee links are read —
 * [dialogue-narrative.md §4 (Import)](../../../docs/architecture/dialogue-narrative.md). SugarCube's macros are
 * read inside the passage scan (`twee-plan.ts`), since its link setters live in the shared link syntax.
 */

export interface Counts {
  macros: number;
  choices: number;
  conditional: number;
}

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
    const name = colon < 0 ? '' : inner.slice(0, colon).trim().toLowerCase();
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

/** Each story format whose logic is stripped before the scan, by its lower-case `StoryData.format` name. */
export const STRIPPERS = {
  harlowe: stripHarlowe,
  chapbook: stripChapbook,
  snowman: stripSnowman,
} as const satisfies Record<string, (text: string, counts: Counts) => string>;

export type StrippedFormat = keyof typeof STRIPPERS;

export function isStrippedFormat(name: string): name is StrippedFormat {
  return Object.hasOwn(STRIPPERS, name);
}
