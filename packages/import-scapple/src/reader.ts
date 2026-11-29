/**
 * The Scapple `.scap` reader (#295): one small XML board, read by the shared namespace-aware XML reader. Written from the
 * observed file format and the MIT `mcp-scapple` format notes; its fast-xml-parser implementation is not copied or used.
 *
 * Notes carry their text or one embedded image, positions, `ConnectedNoteIDs` lines and `PointsToNoteIDs` arrows. Styles do
 * not persist by reference in the board: a style is inferred when the file's own style properties match the note's
 * appearance, so the writer can classify the notes that look like a named style. Background shapes contain notes spatially.
 */
import { attr, childElements, firstChild, readXml, textOf, type XmlElement } from '@caotang/import-read/xml';

const TEXT_CHARS = 50_000;
const BOARD_BYTES = 64 * 1024 * 1024;
const IMAGE_BYTES = 20 * 1024 * 1024;
const NOTE_COUNT = 2_000;
const CONNECTIONS_PER_NOTE = 64;

export interface ScappleImage {
  readonly name: string;
  readonly type: string;
  readonly bytes: Uint8Array;
  readonly supported: boolean;
}

export interface ScappleAppearance {
  readonly fill?: string;
  readonly border?: string;
  readonly textColor?: string;
  readonly alignment?: string;
  readonly borderStyle?: string;
  readonly fontSize?: number;
  readonly bold: boolean;
  readonly italic: boolean;
}

export interface ScappleNote {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
  readonly image?: ScappleImage;
  readonly connected: readonly number[];
  readonly pointsTo: readonly number[];
  readonly appearance: ScappleAppearance;
  readonly styles: readonly string[];
}

export interface ScappleShape {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill?: string;
  readonly border?: string;
}

export interface ScappleStyle {
  readonly id: string;
  readonly name: string;
  readonly textColor?: string;
  readonly fillColor?: string;
  readonly borderColor?: string;
  readonly fontSize?: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly affectsTextColor: boolean;
  readonly affectsBody: boolean;
  readonly affectsFont: boolean;
}

export interface ScappleLoss {
  readonly code: 'field';
  readonly subject: 'dangling-connection' | 'duplicate-id' | 'unsupported-image' | 'invalid-image' | 'formatting' | 'appearance' | 'inferred-style' | 'xml-warning' | 'invalid-note' | 'board-settings' | 'truncated-text' | 'truncated-connections' | 'invalid-connection';
  readonly title?: string;
  readonly value?: string;
  readonly count?: number;
  readonly detail?: string;
  readonly message: string;
}

export interface ScappleBoard {
  readonly version: string;
  readonly notes: readonly ScappleNote[];
  readonly shapes: readonly ScappleShape[];
  readonly styles: readonly ScappleStyle[];
  readonly losses: readonly ScappleLoss[];
}

export type ScappleError =
  | { readonly kind: 'bad-xml'; readonly message: string }
  | { readonly kind: 'not-scapple' }
  | { readonly kind: 'unsupported-version'; readonly version: string }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'empty' };

export type ScappleResult = { readonly ok: true; readonly value: ScappleBoard } | { readonly ok: false; readonly error: ScappleError };

const numberOf = (value: string | undefined, fallback = 0): number => {
  const parsed = Number(value ?? '');
  return Number.isFinite(parsed) ? parsed : fallback;
};

const childText = (element: XmlElement, name: string): string => {
  const child = firstChild(element, name);
  return child === undefined ? '' : textOf(child);
};

/** Borrowed only as the documented ID-range rule from MIT `mcp-scapple`: comma parts, with inclusive `start-end` runs. */
function parseScappleIdRangeDetailed(value: string, limit = CONNECTIONS_PER_NOTE): { readonly ids: number[]; readonly truncated: boolean; readonly invalid: number } {
  const ids: number[] = [];
  let truncated = false;
  let invalid = 0;
  for (const part of value.split(',')) {
    const trimmed = part.trim();
    if (trimmed === '') continue;
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
    if (range !== null) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (end < start) invalid += 1;
      else for (let id = start; id <= end; id += 1) {
        if (ids.length >= limit) {
          truncated = true;
          break;
        }
        ids.push(id);
      }
      if (truncated) break;
      continue;
    }
    if (/^\d+$/.test(trimmed)) {
      if (ids.length >= limit) {
        truncated = true;
        break;
      }
      ids.push(Number(trimmed));
    } else invalid += 1;
  }
  return { ids: [...new Set(ids)], truncated, invalid };
}

/** Reads Scapple's comma-and-inclusive-range id spelling (`1,3-5,7`). */
export function parseScappleIdRange(value: string): number[] {
  return parseScappleIdRangeDetailed(value).ids;
}

function decodeBase64(text: string): Uint8Array | undefined {
  const clean = text.replace(/\s+/g, '');
  if (clean.length === 0 || clean.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return undefined;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    if (char === '=') break;
    const value = alphabet.indexOf(char);
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >>> bits) & 255);
    }
  }
  return new Uint8Array(out);
}

const sniffedSupported = (bytes: Uint8Array): boolean =>
  (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) ||
  (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
  (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50);

function colorOf(text: string): string | undefined {
  const parts = text.trim().split(/\s+/).map(Number);
  return parts.length >= 3 && parts.slice(0, 3).every((part) => Number.isFinite(part)) ? parts.slice(0, 3).map((part) => part.toFixed(5)).join(' ') : undefined;
}

function appearanceOf(note: XmlElement): ScappleAppearance {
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

function styleOf(element: XmlElement): ScappleStyle {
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

function sameColor(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false;
  const a = left.split(' ').map(Number);
  const b = right.split(' ').map(Number);
  return a.every((part, index) => Math.abs(part - (b[index] ?? 99)) < 0.002);
}

function styleMatches(note: ScappleNote, style: ScappleStyle): boolean {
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

function noteOf(element: XmlElement, losses: ScappleLoss[]): ScappleNote | undefined {
  const rawId = attr(element, 'ID');
  const id = rawId !== undefined && /^\d+$/.test(rawId) ? Number(rawId) : -1;
  if (id < 0) {
    losses.push({ code: 'field', subject: 'invalid-note', message: 'A note without a valid numeric id was left out.' });
    return undefined;
  }
  const position = (attr(element, 'Position') ?? '0,0').split(',').map((part) => numberOf(part.trim()));
  const imageElement = firstChild(element, 'ImageData');
  let image: ScappleImage | undefined;
  if (imageElement !== undefined) {
    const bytes = decodeBase64(textOf(imageElement));
    const name = attr(imageElement, 'Name') ?? `scapple-image-${id}`;
    const type = attr(imageElement, 'Type') ?? '';
    if (bytes === undefined) losses.push({ code: 'field', subject: 'invalid-image', title: name, message: `The image "${name}" is not valid base64, so it was left out.` });
    else if (bytes.length > IMAGE_BYTES) losses.push({ code: 'field', subject: 'unsupported-image', title: name, detail: 'size', message: `The image "${name}" is larger than ${IMAGE_BYTES} bytes, so it was left out.` });
    else {
      image = { name, type, bytes, supported: sniffedSupported(bytes) };
      if (!image.supported) losses.push({ code: 'field', subject: 'unsupported-image', title: name, value: type, detail: 'format', message: `The image "${name}" is not a PNG, JPEG or WebP picture, so it is named but not imported.` });
    }
  }
  const text = childText(element, 'String').slice(0, TEXT_CHARS);
  if (childText(element, 'String').length > TEXT_CHARS) losses.push({ code: 'field', subject: 'truncated-text', title: `note ${id}`, value: String(TEXT_CHARS), message: `The text of note ${id} is too long; text after ${TEXT_CHARS} characters is left out.` });
  const appearance = appearanceOf(element);
  const fontSize = attr(element, 'FontSize');
  const connectedRange = parseScappleIdRangeDetailed(childText(element, 'ConnectedNoteIDs'));
  const pointsRange = parseScappleIdRangeDetailed(childText(element, 'PointsToNoteIDs'));
  if (connectedRange.truncated || pointsRange.truncated) losses.push({ code: 'field', subject: 'truncated-connections', title: `note ${id}`, value: String(CONNECTIONS_PER_NOTE), message: `Note ${id} has more than ${CONNECTIONS_PER_NOTE} connections in one list; the rest are left out.` });
  const invalidConnections = connectedRange.invalid + pointsRange.invalid;
  if (invalidConnections > 0) losses.push({ code: 'field', subject: 'invalid-connection', title: `note ${id}`, count: invalidConnections, message: `${invalidConnections} connection entr${invalidConnections === 1 ? 'y' : 'ies'} of note ${id} are not numeric ids or ranges and were left out.` });
  return {
    id,
    x: position[0] ?? 0,
    y: position[1] ?? 0,
    width: numberOf(attr(element, 'Width'), 140),
    height: numberOf(attr(element, 'Height'), 30),
    text,
    ...(image === undefined ? {} : { image }),
    connected: connectedRange.ids,
    pointsTo: pointsRange.ids,
    appearance: { ...appearance, ...(fontSize === undefined ? {} : { fontSize: numberOf(fontSize) }) },
    styles: [],
  };
}

/** Reads one `.scap` XML file. Malformed XML is a named refusal; dangling arrows are losses because the rest of the board is still useful. */
export function readScapple(bytes: Uint8Array): ScappleResult {
  if (bytes.length > BOARD_BYTES) return { ok: false, error: { kind: 'too-large' } };
  const parsed = readXml(bytes, { maxInput: BOARD_BYTES });
  if (!parsed.ok) return { ok: false, error: { kind: 'bad-xml', message: parsed.error.message } };
  const root = parsed.document.root;
  if (root.local !== 'ScappleDocument') return { ok: false, error: { kind: 'not-scapple' } };
  const version = attr(root, 'Version') ?? '';
  if (!['1.1', '1.2'].includes(version)) return { ok: false, error: { kind: 'unsupported-version', version } };
  const losses: ScappleLoss[] = [];
  for (const warning of parsed.document.warnings) losses.push({ code: 'field', subject: 'xml-warning', value: warning.example, count: warning.count, message: `${warning.count} XML ${warning.code} warning${warning.count === 1 ? '' : 's'} stayed literal, beginning with ${warning.example}.` });
  const notesElement = firstChild(root, 'Notes');
  const rawNotes = notesElement === undefined ? [] : childElements(notesElement, 'Note');
  if (rawNotes.length > NOTE_COUNT) return { ok: false, error: { kind: 'too-large' } };
  const notes = rawNotes.map((element) => noteOf(element, losses)).filter((note): note is ScappleNote => note !== undefined);
  if (notes.length === 0) return { ok: false, error: { kind: 'empty' } };
  const ids = new Set<number>();
  for (const note of notes) {
    if (ids.has(note.id)) losses.push({ code: 'field', subject: 'duplicate-id', value: String(note.id), message: `Note id ${note.id} is used more than once; both notes import, but connections to it may be ambiguous.` });
    ids.add(note.id);
  }
  for (const note of notes) {
    const dangling = [...new Set([...note.connected, ...note.pointsTo].filter((target) => !ids.has(target)))];
    if (dangling.length > 0) losses.push({ code: 'field', subject: 'dangling-connection', title: note.text.trim().split('\n')[0] || `note ${note.id}`, value: dangling.join(', '), count: dangling.length, message: `${dangling.length} connection${dangling.length === 1 ? '' : 's'} from note ${note.id} name${dangling.length === 1 ? 's' : ''} missing note${dangling.length === 1 ? '' : 's'} ${dangling.join(', ')}.` });
  }
  const stylesElement = firstChild(root, 'NoteStyles');
  const styles = (stylesElement === undefined ? [] : childElements(stylesElement, 'Style')).map(styleOf);
  const styledNotes = notes.map((note) => ({ ...note, styles: styles.filter((style) => styleMatches(note, style)).map((style) => style.name).filter((name) => name !== '') }));
  const shapesElement = firstChild(root, 'BackgroundShapes');
  const shapes = (shapesElement === undefined ? [] : childElements(shapesElement, 'Shape')).map((element) => {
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
  });
  if (rawNotes.some((note) => firstChild(note, 'Formatting') !== undefined)) losses.push({ code: 'field', subject: 'formatting', message: 'Inline bold, italic and font ranges in Scapple notes are flattened to plain text.' });
  const boardSettings = ['AutoFit', 'UISettings', 'PrintSettings'].filter((name) => firstChild(root, name) !== undefined).length;
  if (boardSettings > 0) losses.push({ code: 'field', subject: 'board-settings', count: boardSettings, message: `${boardSettings} Scapple board display or print settings are not imported.` });
  losses.push({ code: 'field', subject: 'appearance', count: styledNotes.length, message: `Positions, colours, borders, fonts and alignment of ${styledNotes.length} notes are not kept; reading order, background-shape grouping and the chosen style classification carry the board's structure.` });
  if (styles.length > 0) losses.push({ code: 'field', subject: 'inferred-style', count: styles.length, message: 'Scapple does not store a style reference on its notes, so style membership is inferred by matching the file\'s style properties against each note\'s appearance.' });
  return { ok: true, value: { version, notes: styledNotes, shapes, styles, losses } };
}
