/**
 * Scrivener's marks inside a document's text, turned into Markdown: style markers (`<$Scr_H::n>`), inline annotations and
 * footnotes in both serialisations, and linked comments placed as footnotes at their anchor or as notes.
 */

import type { ImportDocument } from '@caotang/import-core';
import type { RtfLink } from '@caotang/import-rtf';
import type { LinkedScrivenerComment } from './files.js';

function markedStyle(text: string, styleName: string | undefined): string {
  const lower = (styleName ?? '').toLowerCase();
  const render = (content: string): string => {
    if (/heading|title|chapter|part/.test(lower)) return `\n\n## ${content.trim()}\n\n`;
    if (/quote|blockquote|block quote/.test(lower)) return `\n\n> ${content.trim()}\n\n`;
    return content;
  };
  return text
    .replace(/<\$Scr_H::\d+>([\s\S]*?)\\?<!\$Scr_H::\d+>/g, (_match, content: string) => render(content))
    .replace(/<\$Scr_Ps::\d+>([\s\S]*?)\\?<!\$Scr_Ps::\d+>/g, (_match, content: string) => render(content));
}

/** Text, then a blank line, then `definitions` one per line, when there are any. */
const withDefinitions = (body: string, definitions: readonly string[]): string => (definitions.length === 0 ? body : `${body}${body === '' ? '' : '\n\n'}${definitions.join('\n')}`);

export function markdownOf(document: ImportDocument): string {
  const parts: string[] = [];
  for (const block of document.blocks) {
    if (block.kind === 'heading' || block.kind === 'para' || block.kind === 'other') parts.push(markedStyle(block.md, block.src?.styleName));
    else if (block.kind === 'break') parts.push('***');
    else if (block.kind === 'image') parts.push(`![${block.alt}](${block.assetRef})`);
  }
  const notes = (document.footnotes ?? []).map((footnote) => `[^${footnote.label}]: ${footnote.md.trim()}`);
  return withDefinitions(parts.filter((part) => part.trim() !== '').join('\n\n'), notes);
}

export function commentsOf(document: ImportDocument): string {
  return (document.comments ?? [])
    .map((comment) => (comment.author === undefined ? comment.md : `${comment.author}: ${comment.md}`))
    .filter((text) => text.trim() !== '')
    .join('\n\n');
}

function markerText(text: string): string {
  return text.replace(/\\\\/g, '\\').replace(/\\([[\]`*_~!])/g, '$1').trim();
}

/** Inline annotations become notes (with the words before them as the anchor) and inline footnotes numbered references. */
export function stripScrivenerMarkers(markdown: string, startFootnote: number): { body: string; notes: string[]; nextFootnote: number } {
  const notes: string[] = [];
  const definitions: string[] = [];
  let nextFootnote = startFootnote;
  const annotation = (text: string, offset: number, whole: string): string => {
    const anchor = whole.slice(0, offset).replace(/[*_`\\[\]]/g, '').trim().split(/\s+/).slice(-8).join(' ');
    const note = markerText(text);
    if (note !== '') notes.push(`> Annotation${anchor === '' ? '' : ` (near "${anchor}")`}: ${note}`);
    return '';
  };
  const footnote = (_match: string, text: string): string => {
    const label = `[^${nextFootnote}]`;
    nextFootnote += 1;
    const note = markerText(text);
    if (note !== '') definitions.push(`${label}: ${note}`);
    return label;
  };

  let body = markdown.replace(/\\_(?:annot|comm|inl)[\s\S]*?_Scrv_(?:annot|comm|inl)[ \t]?/g, (match, offset: number, whole: string) => {
    const inner = match.replace(/^\\_(?:annot|comm|inl)/, '').replace(/_Scrv_(?:annot|comm|inl)\s?$/, '');
    const at = inner.lastIndexOf('=');
    return annotation(at < 0 ? inner : inner.slice(at + 1), offset, whole);
  });
  body = body.replace(/\\_fn=([\s\S]*?)_Scrv_fn/g, footnote);
  body = body.replace(/\\\\Scrv_(?:annot|comm|inl)[\s\S]*?\\\\end_Scrv_(?:annot|comm|inl)[ \t]?/g, (match, offset: number, whole: string) =>
    annotation(/\\\\text=([\s\S]*?)\\\\end_Scrv/.exec(match)?.[1] ?? '', offset, whole),
  );
  body = body.replace(/\\\\Scrv_fn=([\s\S]*?)\\\\end_Scrv_fn/g, footnote);

  body = body.replace(/\\?<!\$Scr_[^>]+>/g, '').replace(/<\$Scr_[^>]+>/g, '');
  body = body.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { body: withDefinitions(body, definitions), notes, nextFootnote };
}

/** The `occurrence`th match `find` gives, each search starting one past the last match; -1 when there are fewer. */
function nth(occurrence: number, find: (from: number) => number): number {
  let found = -1;
  let from = 0;
  for (let count = 0; count < occurrence; count += 1) {
    found = find(from);
    if (found < 0) break;
    from = found + 1;
  }
  return found;
}

const isEmphasis = (ch: string | undefined): boolean => ch === '*' || ch === '_' || ch === '~' || ch === '`';

/** Where the `occurrence`th `anchor` ends in the Markdown (after any closing emphasis), matching through escapes and emphasis; -1 when absent. */
function anchorEnd(markdown: string, anchor: string, occurrence: number): number {
  if (anchor === '') return -1;
  const extend = (end: number): number => {
    let at = end;
    while (at < markdown.length && isEmphasis(markdown[at])) at += 1;
    return at;
  };
  const direct = nth(occurrence, (from) => markdown.indexOf(anchor, from));
  if (direct >= 0) return extend(direct + anchor.length);
  const visible: { readonly ch: string; readonly end: number }[] = [];
  for (let at = 0; at < markdown.length; at += 1) {
    const ch = markdown[at] as string;
    if (ch === '\\' && at + 1 < markdown.length) {
      visible.push({ ch: markdown[at + 1] as string, end: at + 2 });
      at += 1;
    } else if (!isEmphasis(ch)) {
      visible.push({ ch, end: at + 1 });
    }
  }
  const plain = visible.map((part) => part.ch).join('');
  const found = nth(occurrence, (from) => plain.indexOf(anchor, from));
  if (found < 0) return -1;
  const last = visible[found + anchor.length - 1];
  return last === undefined ? -1 : extend(last.end);
}

function appendFootnoteReference(body: string, label: string): string {
  const match = /(?:^|\n+)(\[\^\d+\]:[\s\S]*)$/.exec(body);
  if (match === null) return `${body}${body.endsWith(' ') || body === '' ? '' : ' '}${label}`;
  const definitionStart = match.index + match[0].length - (match[1] ?? '').length;
  const separator = body.slice(match.index, definitionStart);
  const prose = body.slice(0, definitionStart).replace(/[\s]+$/u, '');
  return `${prose}${prose === '' ? '' : ' '}${label}${separator}${body.slice(definitionStart)}`;
}

const occurrencesIn = (text: string, needle: string): number => {
  if (needle === '') return 0;
  let count = 0;
  let at = 0;
  while ((at = text.indexOf(needle, at)) >= 0) {
    count += 1;
    at += needle.length;
  }
  return count;
};

function anchorOccurrence(blockTexts: readonly string[], link: RtfLink): number {
  const anchor = link.text.trim();
  if (anchor === '') return 1;
  let occurrence = 0;
  for (let index = 0; index < link.blockIndex && index < blockTexts.length; index += 1) occurrence += occurrencesIn(blockTexts[index] ?? '', anchor);
  const current = (blockTexts[link.blockIndex] ?? '').slice(0, link.plainOffset + link.text.length);
  return occurrence + Math.max(1, occurrencesIn(current, anchor));
}

/** Linked comments: a footnote comment becomes a numbered reference at its anchor, any other comment a note. */
export function applyLinkedComments(markdown: string, links: readonly RtfLink[], blockTexts: readonly string[], comments: readonly LinkedScrivenerComment[], startFootnote: number): { body: string; notes: string[]; nextFootnote: number; missing: number } {
  let body = markdown;
  const notes: string[] = [];
  const definitions: string[] = [];
  let nextFootnote = startFootnote;
  let missing = 0;
  const byId = new Map(comments.map((comment) => [comment.id.toLowerCase(), comment]));
  for (const link of links) {
    const match = /^scrivcmt:\/\/([^/?#]+)/i.exec(link.target);
    if (match === null) continue;
    const comment = byId.get((match[1] ?? '').toLowerCase());
    if (comment === undefined) { missing += 1; continue; }
    if (comment.md === '') continue;
    const anchor = link.text.trim();
    if (comment.footnote) {
      const label = `[^${nextFootnote}]`;
      nextFootnote += 1;
      definitions.push(`${label}: ${comment.md.replace(/\n{2,}/g, '\n')}`);
      const end = anchorEnd(body, anchor, anchorOccurrence(blockTexts, link));
      body = end < 0 ? appendFootnoteReference(body, label) : `${body.slice(0, end)}${label}${body.slice(end)}`;
    } else {
      notes.push(`> Comment${anchor === '' ? '' : ` (near "${anchor.replace(/\n+/g, ' ')}")`}: ${comment.md.replace(/\n+/g, ' ')}`);
    }
  }
  return { body: withDefinitions(body, definitions), notes, nextFootnote, missing };
}

/** A document's Markdown with Scrivener's inline marks and linked comments resolved; `notes` holds its comments and annotations. */
export function resolveMarks(
  read: { readonly markdown: string; readonly comments: string; readonly links: readonly RtfLink[]; readonly blockTexts: readonly string[] },
  comments: readonly LinkedScrivenerComment[],
): { body: string; notes: string; missing: number } {
  const used = [...read.markdown.matchAll(/\[\^(\d+)\]/g)].reduce((max, match) => Math.max(max, Number(match[1])), 0);
  const stripped = stripScrivenerMarkers(read.markdown, used + 1);
  const linked = applyLinkedComments(stripped.body, read.links, read.blockTexts, comments, stripped.nextFootnote);
  return { body: linked.body, notes: [read.comments, ...stripped.notes, ...linked.notes].filter((part) => part !== '').join('\n\n'), missing: linked.missing };
}
