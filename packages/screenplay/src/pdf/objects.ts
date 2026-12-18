/**
 * `@caotang/pdf-fonts` objects as PDF file text: values, dictionaries and streams (`objectsText`), and a CID font's
 * objects (`cidFontText`). `writer.ts` writes them at the ids it has numbered; the colour emoji's Type 3 fonts and
 * the CID fonts share `objectsText`.
 */

import { cidFontObjects, type CidSubset, type PdfObject, type PdfValue } from '@caotang/pdf-fonts';

import { hex, num, pdfString } from './strings.js';

/** A PDF value as the file writes it. */
function valueText(value: PdfValue, first: number): string {
  if (typeof value === 'number') return num(value);
  if (Array.isArray(value)) return `[${(value as readonly PdfValue[]).map((item) => valueText(item, first)).join(' ')}]`;
  const object = value as Exclude<PdfValue, number | readonly PdfValue[]>;
  if ('name' in object) return `/${object.name}`;
  if ('string' in object) return `(${pdfString(object.string)})`;
  if ('ref' in object) return `${first + object.ref} 0 R`;
  if ('raw' in object) return object.raw;
  return `<< ${Object.entries(object.dict).map(([key, item]) => `/${key} ${valueText(item, first)}`).join(' ')} >>`;
}

/**
 * Objects of `@caotang/pdf-fonts` as file text, the first one numbered `first`. A binary stream is written in hexadecimal; with
 * `deflate`, a text stream is compressed first and written in hexadecimal too.
 */
export function objectsText(objects: readonly PdfObject[], first: number, deflate?: (data: Uint8Array) => Uint8Array): string[] {
  return objects.map((object) => {
    if (object.raw !== undefined) return object.raw;
    const dict = Object.entries(object.dict).map(([key, item]) => `/${key} ${valueText(item, first)}`);
    const { stream } = object;
    if (stream === undefined) return `<< ${dict.join(' ')} >>`;
    const packed = typeof stream === 'string' && deflate !== undefined ? deflate(new TextEncoder().encode(stream)) : undefined;
    const body = packed !== undefined ? hex(packed) : typeof stream === 'string' ? stream : hex(stream);
    const filter = packed !== undefined ? ['/Filter [/ASCIIHexDecode /FlateDecode]'] : typeof stream === 'string' ? [] : ['/Filter /ASCIIHexDecode'];
    return `<< /Length ${body.length} ${[...dict, ...filter].join(' ')} >>
stream
${body}
endstream`;
  });
}

/** The objects of a CID font (`@caotang/pdf-fonts`, cid-font.ts) as file text, the first one numbered `first`. */
export function cidFontText(font: CidSubset, first: number): string[] {
  return objectsText(cidFontObjects(font), first);
}
