/**
 * The embedded fonts' file objects: the main TrueType font's dictionary, descriptor and program
 * (`embeddedFontObjects`), the count of objects a CID font takes, and the font resource name of each shaped script.
 * `writer.ts` numbers and places them; `content.ts` selects the shaped fonts' resources by name.
 */

import { INDIC_SCRIPT_NAMES, type ShapedScript } from '@caotang/pdf-fonts';

import { COURIER_PRIME_METRICS } from '../fonts/courier-prime-metrics.js';
import { hex } from './strings.js';
import type { PdfFont } from './types.js';

/** How many objects a CID font takes (`cidFontObjects`). */
export const CID_FONT_OBJECTS = 6;

/** The font resource of each script's subset: Arabic, Hebrew, then the Indic scripts in {@link INDIC_SCRIPT_NAMES} order. */
export const SHAPED_FONT: Readonly<Record<ShapedScript, string>> = {
  arabic: 'F4',
  hebrew: 'F5',
  ...Object.fromEntries(INDIC_SCRIPT_NAMES.map((script, i) => [script, `F${6 + i}`])),
} as Record<ShapedScript, string>;

/** The font dictionary for an embedded TrueType font, Courier Prime unless the font brings its own metrics, with WinAnsi codes 32 to 255. */
export function embeddedFontObjects(font: PdfFont, descriptorId: number, fileId: number): { font: string; descriptor: string; file: string } {
  const m = font.metrics ?? COURIER_PRIME_METRICS;
  const widths = Array.from({ length: 224 }, () => String(m.width)).join(' ');
  const program = hex(font.bytes);
  return {
    font:
      `<< /Type /Font /Subtype /TrueType /BaseFont /${m.postScriptName} /FirstChar 32 /LastChar 255 ` +
      `/Widths [${widths}] /Encoding /WinAnsiEncoding /FontDescriptor ${descriptorId} 0 R >>`,
    descriptor:
      `<< /Type /FontDescriptor /FontName /${m.postScriptName} /Flags ${m.flags} /FontBBox [${m.bbox.join(' ')}] ` +
      `/ItalicAngle ${m.italicAngle} /Ascent ${m.ascent} /Descent ${m.descent} /CapHeight ${m.capHeight} ` +
      `/XHeight ${m.xHeight} /StemV ${m.stemV} /MissingWidth ${m.width} /FontFile2 ${fileId} 0 R >>`,
    file: `<< /Length ${program.length} /Length1 ${font.bytes.length} /Filter /ASCIIHexDecode >>\nstream\n${program}\nendstream`,
  };
}
