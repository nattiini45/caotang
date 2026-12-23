/**
 * The Scapple appearance reader (#295): a note's `Appearance`, a `NoteStyles` style and a background shape read from
 * the board's XML, and the rule that matches a style against a note's appearance because Scapple stores no style
 * reference on a note (a style is inferred from the properties that agree).
 */

import { attr, firstChild, textOf, type XmlElement } from '@caotang/import-read/xml';

import type { ScappleAppearance, ScappleNote, ScappleShape, ScappleStyle } from './types.js';
import { childText, colorOf, numberOf, sameColor } from './values.js';

export function appearanceOf(note: XmlElement): ScappleAppearance {
  const appearance = firstChild(note, 'Appearance');
  if (appearance === undefined) return { bold: false, italic: false };
  const border = firstChild(appearance, 'Border');
  return {
    ...(colorOf(childText(appearance, 'Fill')) === undefined ? {} : { fill: colorOf(childText(appearance, 'Fill')) }),
    ...(border !== undefined && colorOf(textOf(border)) !== undefined ? { border: colorOf(textOf(border)) } : {}),
    ...(colorOf(childText(appearance, 'TextColor')) === undefined ? {} : { textColor: colorOf(childText(appearance, 'TextColor')) }),
    ...(childText(appearance, 'Alignment') === '' ? {} : { alignment: childText(appearance, 'Alignment') }),
    ...(border === undefined || attr(border, 'Style') === undefined ? {} : { borderStyle: attr(border, 'Style') }),
    ...(childText(appearance, 'FontSize') === '' ? {} : { fontSize: numberOf(childText(appearance, 'FontSize')) }),
    bold: childText(appearance, 'IsBold') === 'Yes',
    italic: childText(appearance, 'IsItalic') === 'Yes',
  };
}

export function styleOf(element: XmlElement): ScappleStyle {
  const yes = (name: string): boolean => attr(element, name) === 'Yes';
  return {
    id: attr(element, 'ID') ?? '',
    name: attr(element, 'Name') ?? '',
    ...(colorOf(childText(element, 'TextColor')) === undefined ? {} : { textColor: colorOf(childText(element, 'TextColor')) }),
    ...(colorOf(childText(element, 'FillColor')) === undefined ? {} : { fillColor: colorOf(childText(element, 'FillColor')) }),
    ...(colorOf(childText(element, 'BorderColor')) === undefined ? {} : { borderColor: colorOf(childText(element, 'BorderColor')) }),
    ...(childText(element, 'FontSize') === '' ? {} : { fontSize: numberOf(childText(element, 'FontSize')) }),
    bold: childText(element, 'IsBold') === 'Yes',
    italic: childText(element, 'IsItalic') === 'Yes',
    affectsTextColor: yes('AffectTextColor'),
    affectsBody: yes('AffectNoteBody'),
    affectsFont: yes('AffectFontStyle'),
  };
}

/** Whether a style's properties, among the ones it affects, all agree with the note's appearance. */
export function styleMatches(note: ScappleNote, style: ScappleStyle): boolean {
  let checked = false;
  let matched = true;
  if (style.affectsTextColor && style.textColor !== undefined) {
    checked = true;
    matched &&= sameColor(note.appearance.textColor, style.textColor);
  }
  if (style.affectsBody) {
    if (style.fillColor !== undefined) {
      checked = true;
      matched &&= sameColor(note.appearance.fill, style.fillColor);
    }
    if (style.borderColor !== undefined) {
      checked = true;
      matched &&= sameColor(note.appearance.border, style.borderColor);
    }
  }
  if (style.affectsFont) {
    if (style.fontSize !== undefined) {
      checked = true;
      matched &&= note.appearance.fontSize !== undefined && Math.abs(note.appearance.fontSize - style.fontSize) < 0.01;
    }
    if (style.bold) {
      checked = true;
      matched &&= note.appearance.bold;
    }
    if (style.italic) {
      checked = true;
      matched &&= note.appearance.italic;
    }
  }
  return checked && matched;
}

/** A background shape's position, size and colours. */
export function shapeOf(element: XmlElement): ScappleShape {
  const position = (attr(element, 'Position') ?? '0,0').split(',').map((part) => Number(part.trim()));
  const appearance = firstChild(element, 'Appearance');
  const border = appearance === undefined ? undefined : firstChild(appearance, 'Border');
  return {
    id: numberOf(attr(element, 'ID'), -1),
    x: position[0] ?? 0,
    y: position[1] ?? 0,
    width: numberOf(attr(element, 'Width'), 100),
    height: numberOf(attr(element, 'Height'), 100),
    ...(appearance !== undefined && colorOf(childText(appearance, 'Fill')) !== undefined ? { fill: colorOf(childText(appearance, 'Fill')) } : {}),
    ...(border !== undefined && colorOf(textOf(border)) !== undefined ? { border: colorOf(textOf(border)) } : {}),
  };
}
