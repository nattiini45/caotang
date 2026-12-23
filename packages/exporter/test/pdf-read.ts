/**
 * Reading a PDF back in the exporter tests: the decompressed content stream of a page, the embedded font programs,
 * the Type 0 fonts and the text their ToUnicode maps give back, the ActualText strings of a page, and the text as
 * pdf-lib writes a Tj hex string. Shared by the contact-sheet, bold, media-pdf, rtl and comic PDF tests; rtl-text.ts
 * builds the drawn runs on top of it. Not a test file: importing it registers no suites.
 */

import { PDFArray, PDFDict, type PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { unzlibSync } from 'fflate/browser';

/** A stream's bytes, decompressed when the file stores it with FlateDecode. */
export function inflated(stream: PDFRawStream): Uint8Array {
  return stream.dict.get(PDFName.of('Filter')) === PDFName.of('FlateDecode') ? unzlibSync(stream.contents) : stream.contents;
}

/** One page's content stream, decompressed, as text. */
export function pageContent(pdf: PDFDocument, index: number): string {
  const contents = pdf.getPage(index).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => pdf.context.lookup(ref)) : [contents];
  return streams.map((stream) => (stream instanceof PDFRawStream ? new TextDecoder('latin1').decode(inflated(stream)) : '')).join('\n');
}

/** Each ToUnicode entry of the file's Type 0 fonts, decoded: the text one CID gives back when it is copied. */
export function toUnicodeEntries(pdf: PDFDocument): string[] {
  const entries: string[] = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object.get(PDFName.of('Subtype')) !== PDFName.of('Type0')) continue;
    const ref = object.get(PDFName.of('ToUnicode'));
    const stream = ref === undefined ? undefined : pdf.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) continue;
    for (const match of new TextDecoder().decode(inflated(stream)).matchAll(/<[0-9a-fA-F]+>\s*<([0-9a-fA-F]+)>/g)) {
      const hex = match[1] ?? '';
      const units: number[] = [];
      for (let i = 0; i + 4 <= hex.length; i += 4) units.push(parseInt(hex.slice(i, i + 4), 16));
      // The writers' stand-in for a glyph with no text (.notdef maps to U+FFFF) is no text to a reader.
      const text = String.fromCharCode(...units.filter((unit) => unit !== 0xffff));
      if (text !== '') entries.push(text);
    }
  }
  return entries;
}

/**
 * The text the file's ToUnicode maps hold: what a PDF reader extracts when it copies or searches the text set in the
 * fallback font. pdf-lib writes one `bfrange`/`bfchar` entry per glyph with its UTF-16 code units in hex.
 */
export function toUnicodeText(pdf: PDFDocument): string {
  return toUnicodeEntries(pdf).join('');
}

/** The embedded font programs (FontFile2 streams) in the file, decompressed. Helvetica is built in, so it has none. */
export function embeddedFontFiles(pdf: PDFDocument): Uint8Array[] {
  const files: Uint8Array[] = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || object.get(PDFName.of('Type')) !== PDFName.of('FontDescriptor')) continue;
    const ref = object.get(PDFName.of('FontFile2'));
    const stream = ref === undefined ? undefined : pdf.context.lookup(ref);
    if (stream instanceof PDFRawStream) files.push(inflated(stream));
  }
  return files;
}

/** The base fonts of the file's Type 0 fonts, in the order its objects hold them. */
export function type0Fonts(pdf: PDFDocument): string[] {
  const names: string[] = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict && object.get(PDFName.of('Subtype')) === PDFName.of('Type0')) names.push(String(object.get(PDFName.of('BaseFont'))));
  }
  return names;
}

/** The `/ActualText` strings of a content stream, in the order they are written. */
export function actualTextsOf(content: string): string[] {
  return [...content.matchAll(/\/ActualText <FEFF([0-9A-F]*)>/g)].map((match) =>
    String.fromCharCode(...(match[1]?.match(/.{4}/g) ?? []).map((hex) => parseInt(hex, 16))),
  );
}

/** The upper-case hex of a text's code points, as pdf-lib writes a WinAnsi `Tj` string. */
export function hexOf(text: string): string {
  return [...text].map((char) => (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(2, '0')).join('');
}
