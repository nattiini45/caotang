/**
 * The SpreadsheetML element helpers (#289): direct element children by local name, and a rich-text container's string
 * — its own `t`, or every run's `t`, without the phonetic reading aids. Shared by the workbook and worksheet readers;
 * over the shared XML reader, no DOM and no dependency.
 */

import { textOf, type XmlElement } from '@caotang/import-read/xml';

/** SpreadsheetML text with its `_xHHHH_` escapes undone. A literal sequence is stored as `_x005F_xHHHH_`, and one replacement pass reads it back as the literal. */
export function xlsxString(text: string): string {
  return text.replaceAll(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

/** The direct element children of `element` with this local name. */
export function kids(element: XmlElement, local: string): XmlElement[] {
  return element.children.filter((child): child is XmlElement => child.type === 'element' && child.local === local);
}

/** The first direct element child of `element` with this local name. */
export const kid = (element: XmlElement, local: string): XmlElement | undefined => kids(element, local)[0];

/** A shared or inline string: its own `t`, or every run's `t`, without the phonetic reading aids. */
export function richText(container: XmlElement): string {
  const own = kid(container, 't');
  if (own !== undefined) return xlsxString(textOf(own));
  return kids(container, 'r')
    .map((run) => kid(run, 't'))
    .filter((text): text is XmlElement => text !== undefined)
    .map((text) => xlsxString(textOf(text)))
    .join('');
}
