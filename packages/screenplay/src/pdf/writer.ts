/**
 * `writePdf`: numbers and places every object (catalogue, pages, fonts, info dictionary, the PDF/A objects), writes
 * each page's content stream from `content.ts`, the structure tree when profiled, and the head, xref and trailer.
 * `pdf.ts` re-exports it as the writer's entry point.
 */

import { INDIC_SCRIPT_NAMES, srgbIccProfile, type CidSubset, type IndicScript } from '@caotang/pdf-fonts';

import { PAGE_GEOMETRY } from '../paginate.js';
import { contentStream } from './content.js';
import { CID_FONT_OBJECTS, SHAPED_FONT, embeddedFontObjects } from './fonts.js';
import { cidFontText, objectsText } from './objects.js';
import { fileId, winAnsiToUnicode, xmpPacket } from './pdfa.js';
import { hex, infoString, pdfString } from './strings.js';
import type { PageMarks, PdfCidFont, PdfColourEmojiFont, PdfEmojiFont, PdfFont, PdfInfo, PdfRtlFonts, PdfText } from './types.js';

/**
 * Writes one PDF from pages of positioned text. Object 1 is the catalogue, 2 the page tree,
 * 3 the font, 4 the info dictionary. Each page then takes two objects: the page, and its
 * content stream. An embedded font adds its descriptor and its program after the pages, a CJK fallback that prints at
 * least one character adds its six objects after those, and an emoji font that prints at least one unit its six after
 * those, and an Arabic, a Hebrew and a Devanagari font that print at least one glyph their six each after those, and the objects of
 * the colour emoji fonts (type3.ts) last. Every page names each font the file has.
 *
 * A document with nothing to print writes one blank page: PDF 1.7 §7.7.3.2 asks the page tree to hold at least one
 * page, and a reader refuses a file whose page tree is empty.
 */
export function writePdf(
  pages: readonly (readonly PdfText[])[],
  info: PdfInfo = {},
  font?: PdfFont,
  cjk?: PdfCidFont,
  emojiFont?: PdfEmojiFont,
  rtlFonts?: PdfRtlFonts,
  colourFont?: PdfColourEmojiFont,
): Uint8Array<ArrayBuffer> {
  const fallback = cjk === undefined || cjk.glyphs.size === 0 ? undefined : cjk;
  const colour = colourFont === undefined || colourFont.glyphs.size === 0 ? undefined : colourFont;
  const emoji = emojiFont === undefined || emojiFont.glyphs.size === 0 ? undefined : emojiFont;
  const profile = info.profile === 'pdfa-2u';
  // A page tree with no page in it is a file a reader refuses, so a script that prints nothing still writes one page.
  const written: readonly (readonly PdfText[])[] = pages.length === 0 ? [[]] : pages;
  const pageId = (i: number): number => 5 + 2 * i;
  const geometry = PAGE_GEOMETRY[info.pageSize ?? 'Letter'];
  const bodies: string[] = [];
  bodies[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  bodies[1] = `<< /Type /Pages /Kids [${written.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] /Count ${written.length} >>`;
  const arabic = rtlFonts?.arabic === undefined || rtlFonts.arabic.entries.length === 0 ? undefined : rtlFonts.arabic;
  const hebrew = rtlFonts?.hebrew === undefined || rtlFonts.hebrew.entries.length === 0 ? undefined : rtlFonts.hebrew;
  const indicSubsets = new Map<IndicScript, CidSubset>();
  INDIC_SCRIPT_NAMES.forEach((script) => {
    const subset = rtlFonts?.indic?.[script];
    if (subset !== undefined && subset.entries.length > 0) indicSubsets.set(script, subset);
  });
  const fallbackId = pageId(written.length) + (font === undefined ? 0 : 2);
  const emojiId = fallbackId + (fallback === undefined ? 0 : CID_FONT_OBJECTS);
  const arabicId = emojiId + (emoji === undefined ? 0 : CID_FONT_OBJECTS);
  const hebrewId = arabicId + (arabic === undefined ? 0 : CID_FONT_OBJECTS);
  const indicIdBase = hebrewId + (hebrew === undefined ? 0 : CID_FONT_OBJECTS);
  const colourId = indicIdBase + indicSubsets.size * CID_FONT_OBJECTS;
  // PDF/A-2u objects, numbered after the colour fonts: a ToUnicode on the WinAnsi font, the XMP packet, the sRGB
  // output intent, then the structure tree — the document element, one element per marked line, the tree's root and
  // the parent tree last (their ids are set once the marks are counted).
  const pdfaId = colourId + (colour === undefined ? 0 : colour.fonts.objects.length);
  const toUniId = pdfaId;
  const metaId = pdfaId + 1;
  const iccId = pdfaId + 2;
  const intentId = pdfaId + 3;
  const docElemId = pdfaId + 4;
  const firstElemId = pdfaId + 5;
  const toUniRef = (id: number): string => (profile ? ` /ToUnicode ${id} 0 R` : '');
  if (font === undefined) {
    bodies[2] = `<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding${toUniRef(toUniId)} >>`;
  } else {
    const descriptorId = pageId(written.length);
    const objects = embeddedFontObjects(font, descriptorId, descriptorId + 1);
    bodies[2] = `${objects.font.slice(0, -3)}${toUniRef(toUniId)} >>`;
    bodies[descriptorId - 1] = objects.descriptor;
    bodies[descriptorId] = objects.file;
  }
  if (fallback !== undefined) {
    cidFontText(fallback, fallbackId).forEach((body, i) => {
      bodies[fallbackId - 1 + i] = body;
    });
  }
  if (emoji !== undefined) {
    cidFontText(emoji, emojiId).forEach((body, i) => {
      bodies[emojiId - 1 + i] = body;
    });
  }
  if (arabic !== undefined) {
    cidFontText(arabic, arabicId).forEach((body, i) => {
      bodies[arabicId - 1 + i] = body;
    });
  }
  if (hebrew !== undefined) {
    cidFontText(hebrew, hebrewId).forEach((body, i) => {
      bodies[hebrewId - 1 + i] = body;
    });
  }
  const indicIds = new Map<IndicScript, number>();
  let nextIndicId = indicIdBase;
  for (const [script, subset] of indicSubsets) {
    const id = nextIndicId;
    indicIds.set(script, id);
    cidFontText(subset, id).forEach((body, i) => {
      bodies[id - 1 + i] = body;
    });
    nextIndicId += CID_FONT_OBJECTS;
  }
  if (colour !== undefined) {
    objectsText(colour.fonts.objects, colourId, colour.deflate).forEach((body, i) => {
      bodies[colourId - 1 + i] = body;
    });
  }
  const allMarks: PageMarks[] = [];
  if (profile) {
    bodies[toUniId - 1] = `<< /Length ${winAnsiToUnicode().length} >>\nstream\n${winAnsiToUnicode()}\nendstream`;
    bodies[metaId - 1] = `<< /Type /Metadata /Subtype /XML /Length ${xmpPacket(info.title ?? 'Screenplay', info.author, info.producer ?? 'Caotang').length} >>\nstream\n${xmpPacket(info.title ?? 'Screenplay', info.author, info.producer ?? 'Caotang')}\nendstream`;
    bodies[iccId - 1] = `<< /N 3 /Length ${hex(srgbIccProfile()).length} /Filter /ASCIIHexDecode >>\nstream\n${hex(srgbIccProfile())}\nendstream`;
    bodies[intentId - 1] = `<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) /Info (sRGB IEC61966-2.1) /DestOutputProfile ${iccId} 0 R >>`;
    written.forEach(() => allMarks.push({ roles: [] }));
  }
  const fonts =
    '/F1 3 0 R' +
    (fallback === undefined ? '' : ` /F2 ${fallbackId} 0 R`) +
    (emoji === undefined ? '' : ` /F3 ${emojiId} 0 R`) +
    (arabic === undefined ? '' : ` /F4 ${arabicId} 0 R`) +
    (hebrew === undefined ? '' : ` /F5 ${hebrewId} 0 R`) +
    [...indicIds.entries()].map(([script, id]) => ` /${SHAPED_FONT[script]} ${id} 0 R`).join('') +
    (colour === undefined ? '' : colour.fonts.fonts.map((font, i) => ` /CE${i + 1} ${colourId + font.object} 0 R`).join(''));
  const planned = arabic === undefined && hebrew === undefined && indicSubsets.size === 0 ? undefined : rtlFonts;
  const author = info.author === undefined || info.author.trim() === '' ? '' : ` /Author ${infoString(info.author)}`;
  bodies[3] = `<< /Title ${infoString(info.title ?? 'Screenplay')}${author} /Producer ${infoString(info.producer ?? 'Caotang')} >>`;
  written.forEach((lines, i) => {
    const stream = contentStream(lines, geometry.pageHeight, fallback, emoji, planned, colour, profile ? allMarks[i] : undefined);
    bodies[pageId(i) - 1] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${geometry.pageWidth} ${geometry.pageHeight}] ` +
      `/Resources << /Font << ${fonts} >> >>${profile ? ` /StructParents ${i}` : ''} /Contents ${pageId(i) + 1} 0 R >>`;
    bodies[pageId(i)] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  if (profile) {
    // One structure element per marked line, all children of the document element in reading order (page, then MCID).
    const markRefs: number[] = [];
    const nums: string[] = [];
    let elem = firstElemId;
    allMarks.forEach((marks, i) => {
      const pageElems: number[] = [];
      marks.roles.forEach((role, mcid) => {
        bodies[elem - 1] = `<< /Type /StructElem /S /${role} /P ${docElemId} 0 R /Pg ${pageId(i)} 0 R /K ${mcid} >>`;
        pageElems.push(elem);
        markRefs.push(elem);
        elem += 1;
      });
      nums.push(`${i} [${pageElems.map((id) => `${id} 0 R`).join(' ')}]`);
    });
    const rootId = elem;
    const parentTreeId = elem + 1;
    bodies[docElemId - 1] = `<< /Type /StructElem /S /Document /P ${rootId} 0 R /K [${markRefs.map((id) => `${id} 0 R`).join(' ')}] >>`;
    bodies[rootId - 1] = `<< /Type /StructTreeRoot /K ${docElemId} 0 R /ParentTree ${parentTreeId} 0 R /ParentTreeNextKey ${written.length} /RoleMap << /Title /H1 >> >>`;
    bodies[parentTreeId - 1] = `<< /Nums [${nums.join(' ')}] >>`;
    bodies[0] =
      `<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> ` +
      `${info.lang === undefined ? '' : `/Lang (${pdfString(info.lang)}) `}/Metadata ${metaId} 0 R ` +
      `/StructTreeRoot ${rootId} 0 R /OutputIntents [${intentId} 0 R] >>`;
  }

  // The binary comment line: four bytes above 127 under the version line, so the file reads as binary to a text tool.
  // PDF/A-2u requires it (ISO 19005-2 6.1.2); the unprofiled file carries it too, as the PDF spec recommends.
  // `âãÏÓ` encodes to eight bytes all above 127, and decodes back losslessly. It goes in the head, so the body
  // `out` stays ASCII and `out.length` is a byte count.
  const head = new TextEncoder().encode(`${profile ? '%PDF-1.7' : '%PDF-1.4'}\n%âãÏÓ\n`);
  const headLen = head.length;
  let out = '%CAOTANG\n';
  const offsets: number[] = [];
  bodies.forEach((body, index) => {
    offsets.push(headLen + out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = headLen + out.length;
  out += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  const trailerId = profile ? ` /ID [<${fileId(out)}> <${fileId(out)}>]` : '';
  out += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R /Info 4 0 R${trailerId} >>\nstartxref\n${xref}\n%%EOF\n`;
  const body = new TextEncoder().encode(out);
  const pdf = new Uint8Array(headLen + body.length);
  pdf.set(head);
  pdf.set(body, headLen);
  return pdf;
}
