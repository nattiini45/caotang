/**
 * What PDF/A-2u adds to a file: the XMP metadata packet, the WinAnsi font's ToUnicode map and the trailer's file ID.
 * `writer.ts` writes them when `PdfInfo.profile` is `pdfa-2u`; a file without the profile is byte for byte what it
 * was before.
 */

import { WIN_ANSI_EXTRA } from '../winansi.js';

/**
 * One XML character escaped for a text node or attribute, and every non-ASCII code point a numeric
 * character reference: the writer's offsets are character counts, so the packet stays ASCII byte for byte.
 */
function xmlText(text: string): string {
  let out = '';
  for (const ch of text) {
    if (ch === '&') out += '&amp;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else if (ch === '"') out += '&quot;';
    else if (ch.codePointAt(0)! > 0x7f) out += `&#x${ch.codePointAt(0)!.toString(16).toUpperCase()};`;
    else out += ch;
  }
  return out;
}

/**
 * The XMP packet PDF/A carries on the catalogue (ISO 16684): the conformance claim in `pdfaid`, and the document's
 * title, creator and tool in the fields the info dictionary mirrors (PDF/A-2 6.6.2.3 asks them to agree).
 */
export function xmpPacket(title: string, author: string | undefined, producer: string): string {
  // No BOM: the writer keeps every byte ASCII, so the packet starts at the PI.
  return `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>\n` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">\n` +
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n` +
    `<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">\n` +
    `<pdf:Producer>${xmlText(producer)}</pdf:Producer>\n` +
    `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlText(title)}</rdf:li></rdf:Alt></dc:title>\n` +
    (author === undefined ? '' : `<dc:creator><rdf:Seq><rdf:li>${xmlText(author)}</rdf:li></rdf:Seq></dc:creator>\n`) +
    `<pdfaid:part>2</pdfaid:part>\n` +
    `<pdfaid:conformance>U</pdfaid:conformance>\n` +
    `</rdf:Description>\n` +
    `</rdf:RDF>\n` +
    `</x:xmpmeta>\n` +
    `<?xpacket end="w"?>`;
}

/**
 * The ToUnicode CMap on the WinAnsi font (PDF/A-2u asks every character to map to Unicode): codes 32–255 to their
 * character, the Windows-1252 range through `WIN_ANSI_EXTRA`, its five undefined codes left out.
 */
export function winAnsiToUnicode(): string {
  const extra = new Map<number, number>();
  for (const [ch, code] of Object.entries(WIN_ANSI_EXTRA)) extra.set(code, ch.codePointAt(0) ?? 0);
  const pairs: string[] = [];
  for (let code = 0x20; code <= 0xff; code += 1) {
    const uni = code <= 0x7e || code >= 0xa0 ? code : extra.get(code);
    if (uni !== undefined) pairs.push(`<${code.toString(16).toUpperCase().padStart(2, '0')}> <${uni.toString(16).toUpperCase().padStart(4, '0')}>`);
  }
  const chunks: string[] = [];
  for (let i = 0; i < pairs.length; i += 100) {
    chunks.push(`${Math.min(100, pairs.length - i)} beginbfchar\n${pairs.slice(i, i + 100).join('\n')}\nendbfchar`);
  }
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n` +
    `/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n` +
    `1 begincodespacerange\n<00> <FF>\nendcodespacerange\n${chunks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
}

/** A 16-byte file ID: two passes of FNV-1a over the bytes so far, eight different seeds. */
export function fileId(text: string): string {
  const digest = (seed: number): string => {
    let h = seed;
    for (let i = 0; i < text.length; i += 1) h = (Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0);
    return h.toString(16).toUpperCase().padStart(8, '0');
  };
  return digest(0x811c9dc5) + digest(0x01234567) + digest(0x89abcdef) + digest(0xdeadbeef);
}
