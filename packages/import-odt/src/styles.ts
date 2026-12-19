/**
 * The OpenDocument reader's style layer (#298): reads `style:style` records from automatic styles, named styles and
 * the content part, the ordered list styles, and resolves a style through its parent chain. Used by inline.ts and
 * body.ts; stores nothing of its own.
 */

import { attr, firstChild as kid, type XmlElement } from '@caotang/import-read/xml';

import { descendants } from './tree.js';

export interface OdtStyle {
  name: string;
  parent: string | null;
  align: 'left' | 'center' | 'right' | 'justify' | null;
  bold: boolean | null;
  italic: boolean | null;
  strike: boolean | null;
  underline: boolean | null;
  caps: boolean | null;
  pageBreak: boolean | null;
  quote: boolean;
  /** The style names a font, a colour or an indent, none of which the reader keeps. */
  font: boolean;
  colour: boolean;
  indent: boolean;
}

const ALIGN: Readonly<Record<string, OdtStyle['align']>> = { start: 'left', end: 'right', left: 'left', center: 'center', right: 'right', justify: 'justify' };
const QUOTE = /quote|quotation|zitat|citation/i;

/** Every `style:style` in a styles or content part, by name. */
export function collectStyles(root: XmlElement, into: Map<string, OdtStyle>): void {
  for (const element of descendants(root, 'style')) {
    const name = attr(element, 'name');
    if (name === undefined) continue;
    const paragraph = kid(element, 'paragraph-properties');
    const text = kid(element, 'text-properties');
    const align = paragraph === undefined ? undefined : attr(paragraph, 'text-align');
    const weight = text === undefined ? undefined : attr(text, 'font-weight');
    const underline = text === undefined ? undefined : attr(text, 'text-underline-style');
    const fontStyle = text === undefined ? undefined : attr(text, 'font-style');
    const lineThrough = text === undefined ? undefined : attr(text, 'text-line-through-style');
    const transform = text === undefined ? undefined : attr(text, 'text-transform');
    const breakBefore = paragraph === undefined ? undefined : attr(paragraph, 'break-before');
    into.set(name, {
      name,
      parent: attr(element, 'parent-style-name') ?? null,
      align: align === undefined ? null : (Object.hasOwn(ALIGN, align) ? (ALIGN[align] ?? null) : null),
      bold: weight === undefined ? null : weight === 'bold' || Number(weight) >= 600,
      italic: fontStyle === undefined ? null : fontStyle === 'italic',
      strike: lineThrough === undefined ? null : lineThrough !== 'none',
      underline: underline === undefined ? null : underline !== 'none',
      caps: transform === undefined ? null : transform === 'uppercase',
      pageBreak: breakBefore === undefined ? null : breakBefore === 'page',
      quote: QUOTE.test(name),
      font: text !== undefined && (attr(text, 'font-name') !== undefined || attr(text, 'font-family') !== undefined),
      colour: text !== undefined && (attr(text, 'color') !== undefined || attr(text, 'background-color') !== undefined),
      indent: paragraph !== undefined && (attr(paragraph, 'margin-left') !== undefined || attr(paragraph, 'margin-right') !== undefined || attr(paragraph, 'text-indent') !== undefined),
    });
  }
}

/** The names of `text:list-style` styles whose first level numbers its items. */
export function collectListStyles(root: XmlElement, into: Set<string>): void {
  for (const element of descendants(root, 'list-style')) {
    const name = attr(element, 'name');
    if (name !== undefined && kid(element, 'list-level-style-number') !== undefined) into.add(name);
  }
}

/** A style with its parents resolved; a cycle stops at the name already seen. */
export function resolve(styles: ReadonlyMap<string, OdtStyle>, name: string | undefined): OdtStyle | null {
  if (name === undefined) return null;
  const chain: OdtStyle[] = [];
  const seen = new Set<string>();
  let current = styles.get(name);
  while (current !== undefined && !seen.has(current.name)) {
    seen.add(current.name);
    chain.push(current);
    current = current.parent === null ? undefined : styles.get(current.parent);
  }
  const first = chain[0];
  if (first === undefined) return null;
  return {
    name: first.name,
    parent: first.parent,
    align: chain.find((style) => style.align !== null)?.align ?? null,
    bold: chain.find((style) => style.bold !== null)?.bold ?? null,
    italic: chain.find((style) => style.italic !== null)?.italic ?? null,
    strike: chain.find((style) => style.strike !== null)?.strike ?? null,
    underline: chain.find((style) => style.underline !== null)?.underline ?? null,
    caps: chain.find((style) => style.caps !== null)?.caps ?? null,
    pageBreak: chain.find((style) => style.pageBreak !== null)?.pageBreak ?? null,
    quote: chain.some((style) => style.quote),
    font: chain.some((style) => style.font),
    colour: chain.some((style) => style.colour),
    indent: chain.some((style) => style.indent),
  };
}
