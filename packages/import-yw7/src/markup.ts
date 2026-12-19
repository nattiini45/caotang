/**
 * The yWriter inline markup reader (#291): a scene's `SceneContent`, a `Desc` synopsis or a codex field holds
 * `[i]`/`[b]`/`[h1]`-`[h3]` marks beside literal prose. This turns them into Markdown (or strips them for a plain
 * synopsis) with the prose escaped, and counts the underline and unknown tags the import could not keep so the reader's
 * losses can name them. Over the shared plain-text escaping; no DOM and no dependency.
 */

import { escapePlainMarkdown } from '@caotang/import-read/text';

const stripControls = (text: string): string => [...text].map((char) => { const code = char.charCodeAt(0); return code < 32 && char !== '\n' && char !== '\t' ? '' : char === '\u007F' ? '' : char; }).join('');

export const escapePlain = (text: string): string => text.split('\n').map(escapePlainMarkdown).join('\n');

/** Whitespace stays outside an emphasis delimiter, where CommonMark can read the delimiter. */
const wrapEmphasis = (content: string, delimiter: string): string => {
  const lead = /^\s*/.exec(content)?.[0] ?? '';
  const trail = /\s*$/.exec(content)?.[0] ?? '';
  const body = content.slice(lead.length, content.length - trail.length);
  return body === '' ? content : `${lead}${delimiter}${body}${delimiter}${trail}`;
};

/** A yWriter markup field as Markdown text, with literal prose escaped and the formatting the import could not keep counted. */
function readMarkupMode(text: string, markdown: boolean): { text: string; underlined: number; unknown: number } {
  const source = stripControls(text).replace(/\r\n?/g, '\n');
  const escapeText = markdown ? escapePlain : (value: string): string => value;
  let underlined = 0;
  let unknown = 0;

  const parse = (start: number, endTag: string | undefined, depth: number): { out: string; pos: number; closed: boolean } => {
    let out = '';
    let pos = start;
    while (pos < source.length) {
      const open = source.indexOf('[', pos);
      if (open === -1) {
        out += escapeText(source.slice(pos));
        pos = source.length;
        break;
      }
      out += escapeText(source.slice(pos, open));
      const match = /^\[(\/?)([a-zA-Z][a-zA-Z0-9]*)\]/.exec(source.slice(open));
      if (match === null) {
        out += escapeText('[');
        pos = open + 1;
        continue;
      }
      const token = match[0];
      const tag = (match[2] ?? '').toLowerCase();
      const after = open + token.length;
      if (match[1] === '/') {
        if (endTag !== undefined && tag === endTag) return { out, pos: after, closed: true };
        out += escapeText(token);
        pos = after;
        continue;
      }
      if (depth >= 32) {
        out += escapeText(token);
        pos = after;
        continue;
      }
      const inner = parse(after, tag, depth + 1);
      if (!inner.closed) {
        out += escapeText(token) + inner.out;
        pos = inner.pos;
        continue;
      }
      if (markdown && tag === 'i') out += wrapEmphasis(inner.out, '_');
      else if (markdown && tag === 'b') out += wrapEmphasis(inner.out, '**');
      else if (markdown && /^h[1-3]$/.test(tag)) out += `${'#'.repeat(Number(tag.slice(1)))} ${inner.out.trim()}`;
      else {
        if (tag === 'u') underlined += 1;
        else if (!['i', 'b', 'h1', 'h2', 'h3'].includes(tag)) unknown += 1;
        out += inner.out;
      }
      pos = inner.pos;
    }
    return { out, pos, closed: false };
  };

  return { text: parse(0, undefined, 0).out, underlined, unknown };
}

/** A yWriter markup field as Markdown text, with literal prose escaped and the formatting the import could not keep counted. */
export function readMarkup(text: string): { text: string; underlined: number; unknown: number } {
  return readMarkupMode(text, true);
}

/** A yWriter markup field as the plain text of a synopsis: formatting marks go, their words stay. */
export function readPlainMarkup(text: string): { text: string; underlined: number; unknown: number } {
  return readMarkupMode(text, false);
}

/** The scene text's `[i]`/`[b]`/`[hN]` marks become Markdown; underline and unknown formatting are counted. */
export function sceneMarkup(text: string): { body: string; dropped: number; underlined: number; unknown: number } {
  const read = readMarkup(text);
  return { body: read.text, dropped: read.underlined + read.unknown, underlined: read.underlined, unknown: read.unknown };
}
