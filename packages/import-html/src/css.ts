/**
 * The HTML page style rules (#299): the simple .class and inline declarations the walker reads for text-align, bold and
 * page breaks, the class rule scanner, and the block style and signals a wrapper hands down to the blocks it produces.
 */

import type { Align, Signals } from '@caotang/import-core';
import { attr, type XmlElement } from '@caotang/import-read/xml';

import type { ClassStyle, WalkState } from './state.js';

const ALIGN_DECLARATION = /text-align\s*:\s*(left|center|right|justify)/i;
const WEIGHT_DECLARATION = /font-weight\s*:\s*(bold|[6-9]00)/i;

/** The alignment and weight a run of CSS declarations asks for, each present only when the declaration is. */
function declarationsOf(text: string): { align?: Align; bold?: boolean } {
  const align = text.match(ALIGN_DECLARATION);
  const weight = text.match(WEIGHT_DECLARATION);
  return {
    ...(align === null ? {} : { align: (align[1] ?? '').toLowerCase() as Align }),
    ...(weight === null ? {} : { bold: true }),
  };
}

/**
 * Read the simple `.class { … }` rules a web export writes for text-align and font-weight.
 *
 * Both scans walk forward once, by index rather than by a scanning regex: a page of unclosed `<style>` tags, or of `.name` runs with
 * no brace, would make such a regex quadratic, and this reads a file the writer did not write themselves.
 */
export function classStyles(html: string): Map<string, ClassStyle> {
  const styles = new Map<string, ClassStyle>();
  const lower = html.toLowerCase();
  const bodies: string[] = [];
  let at = 0;
  for (;;) {
    const open = lower.indexOf('<style', at);
    if (open < 0) break;
    const end = lower.indexOf('</style', open + 6);
    if (end < 0) break;
    const gt = lower.indexOf('>', open + 6);
    if (gt < 0 || gt > end) {
      at = open + 6;
      continue;
    }
    bodies.push(html.slice(gt + 1, end));
    at = end + 7;
  }
  const text = bodies.join('\n');
  let cursor = 0;
  while (cursor < text.length) {
    const dot = text.indexOf('.', cursor);
    if (dot < 0) break;
    let name = dot + 1;
    while (name < text.length && /[a-zA-Z0-9_-]/.test(text[name] as string)) name += 1;
    if (name === dot + 1) {
      cursor = dot + 1;
      continue;
    }
    let brace = name;
    while (brace < text.length && /\s/.test(text[brace] as string)) brace += 1;
    if (text[brace] !== '{') {
      cursor = name;
      continue;
    }
    const close = text.indexOf('}', brace + 1);
    if (close < 0) break;
    const body = text.slice(brace + 1, close);
    const key = text.slice(dot + 1, name);
    styles.set(key, { ...(styles.get(key) ?? {}), ...declarationsOf(body) });
    cursor = close + 1;
  }
  return styles;
}

/** The block style a wrapper hands down: its own over what it inherited. */
export interface BlockStyle {
  align?: Align;
  bold?: boolean;
  pageBreak?: boolean;
}

/** The effective alignment and weight of a block element: its class rules, then its inline style. */
export function blockStyle(element: XmlElement, state: WalkState): BlockStyle {
  let align: Align | undefined;
  let bold: boolean | undefined;
  const classes = (attr(element, 'class') ?? '').split(/\s+/).filter((name) => name !== '');
  for (const name of classes) {
    const style = state.styles.get(name);
    if (style?.align !== undefined) align = style.align;
    if (style?.bold === true) bold = true;
  }
  const inline = attr(element, 'style') ?? '';
  const own = declarationsOf(inline);
  if (own.align !== undefined) align = own.align;
  if (own.bold === true) bold = true;
  const pageBreak = /page-break-before\s*:\s*(always|page)/i.test(inline) || /break-before\s*:\s*page/i.test(inline);
  return { ...(align === undefined ? {} : { align }), ...(bold === undefined ? {} : { bold }), ...(pageBreak ? { pageBreak: true } : {}) };
}

export function signalsOf(style: BlockStyle, unit: string): Signals | undefined {
  const signals: Signals = {
    ...(style.align === undefined ? {} : { align: style.align }),
    ...(style.bold === undefined ? {} : { allBold: style.bold }),
    ...(style.pageBreak ? { pageBreakBefore: true } : {}),
    ...(unit === '' ? {} : { sourceUnit: unit }),
  };
  return Object.keys(signals).length === 0 ? undefined : signals;
}
