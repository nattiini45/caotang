/**
 * The Scapple `.scap` reader (#295): one small XML board, read by the shared namespace-aware XML reader. Written from the
 * observed file format and the MIT `mcp-scapple` format notes; its fast-xml-parser implementation is not copied or used.
 *
 * Notes carry their text or one embedded image, positions, `ConnectedNoteIDs` lines and `PointsToNoteIDs` arrows. Styles do
 * not persist by reference in the board: a style is inferred when the file's own style properties match the note's
 * appearance, so the writer can classify the notes that look like a named style. Background shapes contain notes spatially.
 *
 * The board's notes, styles and shapes are read by the modules beside this one; the reader itself checks the root and
 * version, walks the notes, resolves duplicate ids, dangling arrows and inferred styles, and names every loss.
 */
import { attr, childElements, firstChild, readXml } from '@caotang/import-read/xml';

import { shapeOf, styleMatches, styleOf } from './appearance.js';
import { BOARD_BYTES, NOTE_COUNT } from './limits.js';
import { noteOf } from './note.js';
import type { ScappleLoss, ScappleNote, ScappleResult, ScappleStyle } from './types.js';

export { parseScappleIdRange } from './idrange.js';
export type {
  ScappleAppearance,
  ScappleBoard,
  ScappleError,
  ScappleImage,
  ScappleLoss,
  ScappleNote,
  ScappleResult,
  ScappleShape,
  ScappleStyle,
} from './types.js';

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
  const styledNotes = notes.map((note) => ({ ...note, styles: styles.filter((style: ScappleStyle) => styleMatches(note, style)).map((style) => style.name).filter((name) => name !== '') }));
  const shapesElement = firstChild(root, 'BackgroundShapes');
  const shapes = (shapesElement === undefined ? [] : childElements(shapesElement, 'Shape')).map(shapeOf);
  if (rawNotes.some((note) => firstChild(note, 'Formatting') !== undefined)) losses.push({ code: 'field', subject: 'formatting', message: 'Inline bold, italic and font ranges in Scapple notes are flattened to plain text.' });
  const boardSettings = ['AutoFit', 'UISettings', 'PrintSettings'].filter((name) => firstChild(root, name) !== undefined).length;
  if (boardSettings > 0) losses.push({ code: 'field', subject: 'board-settings', count: boardSettings, message: `${boardSettings} Scapple board display or print settings are not imported.` });
  losses.push({ code: 'field', subject: 'appearance', count: styledNotes.length, message: `Positions, colours, borders, fonts and alignment of ${styledNotes.length} notes are not kept; reading order, background-shape grouping and the chosen style classification carry the board's structure.` });
  if (styles.length > 0) losses.push({ code: 'field', subject: 'inferred-style', count: styles.length, message: 'Scapple does not store a style reference on its notes, so style membership is inferred by matching the file\'s style properties against each note\'s appearance.' });
  return { ok: true, value: { version, notes: styledNotes, shapes, styles, losses } };
}
