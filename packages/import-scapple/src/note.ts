/**
 * The Scapple note reader (#295): one `<Note>` element read into a note — its numeric id, position and size, text
 * (cut at the cap and named), one embedded image, its connection and arrow id lists, its appearance and its inherited
 * style names are resolved by the reader after all notes are known. Each unkept detail is pushed to the loss list in
 * the order the original reader met it.
 */

import { attr, firstChild, textOf, type XmlElement } from '@caotang/import-read/xml';

import { appearanceOf } from './appearance.js';
import { parseScappleIdRangeDetailed } from './idrange.js';
import { decodeBase64, sniffedSupported } from './image.js';
import { CONNECTIONS_PER_NOTE, IMAGE_BYTES, TEXT_CHARS } from './limits.js';
import type { ScappleImage, ScappleLoss, ScappleNote } from './types.js';
import { childText, numberOf } from './values.js';

export function noteOf(element: XmlElement, losses: ScappleLoss[]): ScappleNote | undefined {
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
