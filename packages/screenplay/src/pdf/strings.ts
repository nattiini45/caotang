/**
 * The writer's string and byte encodings: WinAnsi codes, PDF literal strings, decimal numbers, ASCIIHex, UTF-16BE hex
 * and the info-dictionary string. `pdf.ts` re-exports `pdfString`; `content.ts`, `fonts.ts`, `objects.ts`,
 * `pdfa.ts` and `writer.ts` build their bytes with these.
 */

import { WIN_ANSI_EXTRA, isPrintable } from '../winansi.js';

/** The WinAnsi byte for a character. Anything it cannot encode becomes a question mark. */
function winAnsiCode(ch: string): number {
  const code = ch.codePointAt(0) ?? 0x3f;
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) return code;
  return WIN_ANSI_EXTRA[ch] ?? 0x3f;
}

/** A PDF literal string body: escapes parentheses and backslashes, writes other non-ASCII as octal. */
export function pdfString(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = winAnsiCode(ch);
    if (code === 0x28 || code === 0x29 || code === 0x5c) out += `\\${String.fromCharCode(code)}`;
    else if (code >= 0x20 && code <= 0x7e) out += String.fromCharCode(code);
    else out += `\\${code.toString(8).padStart(3, '0')}`;
  }
  return out;
}

export function num(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function hex(bytes: Uint8Array): string {
  const digits = '0123456789ABCDEF';
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    out += digits.charAt(byte >> 4) + digits.charAt(byte & 15);
    // A line break every 64 bytes keeps the file readable in a text editor. ASCIIHexDecode ignores white space.
    if (i % 64 === 63) out += '\n';
  }
  return `${out}>`;
}

/** UTF-16BE hex of one character, as a ToUnicode map and a text string write it. */
export function utf16Hex(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return out;
}

/** An info-dictionary string: a literal in WinAnsi when every character is printable, UTF-16BE with a byte order mark otherwise. */
export function infoString(text: string): string {
  if ([...text].every(isPrintable)) return `(${pdfString(text)})`;
  return `<FEFF${utf16Hex(text)}>`;
}
