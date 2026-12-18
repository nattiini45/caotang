/**
 * The novelWriter body reader (#294): the inline shortcodes (`[b]`, `[i]`, `[br]`, `[footnote:…]`, layout and field
 * marks) turned into Markdown, alignment markers removed, and a segment rendered as its heading, synopsis, prose,
 * comments and references page. Every dropped shortcode is counted in the shared `losses` map the reader reports.
 */

import type { Segment } from './document.js';

export const cut = (text: string, chars: number): string => (text.length <= chars ? text : `${text.slice(0, chars - 1).trimEnd()}…`);

export function convertShortcodes(text: string, losses: Map<string, number>): string {
  const parse = (pos: number, closing: string | undefined, depth: number, active: readonly string[]): { out: string; end: number; closed: boolean } => {
    if (depth > 32) return { out: text.slice(pos), end: text.length, closed: false };
    let out = '';
    let index = pos;
    while (index < text.length) {
      const close = closing === undefined ? '' : `[/${closing}]`;
      if (close !== '' && text.slice(index, index + close.length).toLowerCase() === close) return { out, end: index + close.length, closed: true };
      const selfClosing = /^\[(br|vspace(?::\d+)?|new page|field:[^\]]+|footnote:[^\]]+)]/i.exec(text.slice(index));
      if (selfClosing !== null) {
        out += selfClosing[0];
        index += selfClosing[0].length;
        continue;
      }
      const open = /^\[([a-z]+)]/i.exec(text.slice(index));
      if (open === null) {
        out += text[index];
        index += 1;
        continue;
      }
      const tag = (open[1] ?? '').toLowerCase();
      const inner = parse(index + open[0].length, tag, depth + 1, [...active, tag]);
      if (inner.closed) {
        if (tag === 'b' && !active.includes('b')) out += `**${inner.out}**`;
        else if (tag === 'i' && !active.includes('i')) out += `_${inner.out}_`;
        else if (tag === 'b' || tag === 'i') out += inner.out;
        else {
          losses.set(tag, (losses.get(tag) ?? 0) + 1);
          out += inner.out;
        }
      } else out += open[0] + inner.out;
      index = inner.end;
    }
    return { out, end: index, closed: false };
  };
  return parse(0, undefined, 0, []).out;
}

export const cleanBodyMeta = (lines: readonly string[], losses: Map<string, number>, footnotes: ReadonlyMap<string, string>): { text: string; truncated: boolean } => {
  const aligned = lines.map((line) => {
    let out = line;
    let lost = false;
    if (/^>>\s+/.test(out)) { out = out.replace(/^>>\s+/, ''); lost = true; }
    else if (/^>\s+/.test(out)) { out = out.replace(/^>\s+/, ''); lost = true; }
    if (/\s+<<\s*$/.test(out)) { out = out.replace(/\s+<<\s*$/, ''); lost = true; }
    if (/\s+<\s*$/.test(out)) { out = out.replace(/\s+<\s*$/, ''); lost = true; }
    if (lost) losses.set('alignment', (losses.get('alignment') ?? 0) + 1);
    return out;
  });
  let text = aligned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  text = convertShortcodes(text, losses)
    .replace(/\[br\]\n?/g, '  \n')
    .replace(/\[(vspace(?::\d+)?|new page)]/g, () => {
      losses.set('layout', (losses.get('layout') ?? 0) + 1);
      return '';
    })
    .replace(/\[field:[^\]]+]/g, () => {
      losses.set('field-shortcode', (losses.get('field-shortcode') ?? 0) + 1);
      return '';
    })
    .replace(/\n{3,}/g, '\n\n');
  const used = new Set<string>();
  text = text.replace(/\[footnote:([^\]]+)]/g, (_match, key: string) => {
    if (!/^[^\]\s]+$/.test(key) || !footnotes.has(key)) {
      losses.set('footnote-reference', (losses.get('footnote-reference') ?? 0) + 1);
      return '';
    }
    used.add(key);
    return `[^${key}]`;
  });
  if (used.size > 0) {
    const definitions = [...used].map((key) => `[^${key}]: ${convertShortcodes(footnotes.get(key) ?? '', losses)}`);
    text = `${text}\n\n${definitions.join('\n')}`;
  }
  return { text: cut(text, BODY_CHARS), truncated: text.length > BODY_CHARS };
};

export const cleanBody = (lines: readonly string[], losses: Map<string, number>, footnotes: ReadonlyMap<string, string>): string => cleanBodyMeta(lines, losses, footnotes).text;

/** One segment rendered as a page: its heading, synopsis, prose, comments and references, each kept when present. */
export function renderSegment(segment: Segment, shortcodes: Map<string, number>, withHeading = true, withSummary = true): string {
  const heading = withHeading && segment.level > 0 ? `${'#'.repeat(segment.level)} ${segment.title}` : '';
  const summaryText = withSummary ? convertShortcodes(segment.synopsis, shortcodes) : segment.synopsis;
  const summary = withSummary && summaryText !== '' ? `## Synopsis\n\n${summaryText}` : '';
  const prose = cleanBody(segment.bodyLines, shortcodes, segment.footnotes);
  const comments = segment.notes.length === 0 ? '' : `## Comments\n\n${segment.notes.join('\n\n')}`;
  const references = [...segment.refs.entries()].flatMap(([key, values]) => values.length === 0 ? [] : [`${key}: ${values.join(', ')}`]).join('\n');
  const referenceText = references === '' ? '' : `## References\n\n${references}`;
  return [heading, summary, prose, comments, referenceText].filter((partText) => partText !== '').join('\n\n').trim();
}

/** The caps the reader cuts a body, a note, a synopsis and a short description to. */
export const BODY_CHARS = 1_000_000;
export const NOTE_CHARS = 50_000;
export const SYNOPSIS_CHARS = 2_000;
export const DESCRIPTION_CHARS = 2_000;
