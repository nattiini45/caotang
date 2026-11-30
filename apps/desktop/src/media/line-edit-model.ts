/**
 * Line-level editing over the two script bodies. These functions replace only the editable words of one physical
 * line, so labels, timing brackets, diverts and line-id tags around those words keep their bytes and their ids.
 */

import { parseInk, type DialogueLine } from '@caotang/dialogue';
import { classifyBodyLines, isMintedScriptId, readTiming, type BodyLineRole } from '@caotang/script';

export interface LineEditSection {
  readonly id: string;
  readonly title: string;
  readonly rows: readonly LineEditRow[];
}

export interface LineEditRow {
  readonly key: string;
  /** 1-based body line. */
  readonly line: number;
  readonly role: string;
  readonly label?: string;
  readonly text: string;
  readonly lineId?: string;
  readonly minted: boolean;
}

/** The 0-based offset at which a 1-based line starts. */
export function lineStartOf(body: string, line: number): number {
  let at = 0;
  for (let current = 1; current < line; current += 1) {
    const next = body.indexOf('\n', at);
    if (next < 0) return body.length;
    at = next + 1;
  }
  return at;
}

/** The body with one span replaced. */
export function replaceRange(body: string, from: number, to: number, text: string): string {
  return `${body.slice(0, from)}${text}${body.slice(to)}`;
}

/** A line of an AV body as the line editor offers it. Text lines have no id because the AV model gives them none. */
export function avLineEditRows(body: string, vocabulary?: readonly string[]): readonly LineEditRow[] {
  return classifyBodyLines(body, vocabulary).map((entry) => {
    const role: BodyLineRole = entry.role;
    const words = role === 'text' ? entry.rest : readTiming(entry.rest, role === 'cue' ? 'cue' : 'line').words;
    return {
      key: `${role}:${entry.line}`,
      line: entry.line,
      role,
      ...(entry.label === undefined ? {} : { label: entry.label }),
      text: words,
      ...(entry.tag === undefined ? {} : { lineId: entry.tag }),
      minted: entry.tag !== undefined && isMintedScriptId(entry.tag, role === 'cue' ? 'cue' : 'line'),
    };
  });
}

/**
 * Replaces the words of one AV content line. `readTiming`'s `words` are the prefix of the labelled content before any
 * applied timing brackets, so replacing that prefix leaves the brackets and the trailing id tag untouched. A malformed
 * line whose parse does not line up that way is refused rather than rewritten.
 */
export function replaceAvLineText(body: string, line: number, text: string, vocabulary?: readonly string[]): string | null {
  const entry = classifyBodyLines(body, vocabulary).find((item) => item.line === line);
  if (entry === undefined) return null;
  const start = lineStartOf(body, line);
  const newline = body.indexOf('\n', start);
  const end = newline < 0 ? body.length : newline;
  const raw = body.slice(start, end);
  const physical = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  const carriage = raw.endsWith('\r') ? 1 : 0;

  if (entry.role === 'text') {
    return replaceRange(body, start, end - carriage, text);
  }

  const colon = physical.indexOf(':');
  if (colon < 0) return null;
  let contentStart = colon + 1;
  while (physical[contentStart] === ' ' || physical[contentStart] === '\t') contentStart += 1;
  const words = readTiming(entry.rest, entry.role === 'cue' ? 'cue' : 'line').words;
  if (physical.slice(contentStart, contentStart + words.length) !== words) return null;
  const wordsEnd = contentStart + words.length;
  let whitespaceEnd = wordsEnd;
  while (physical[whitespaceEnd] === ' ' || physical[whitespaceEnd] === '\t') whitespaceEnd += 1;
  const suffix = physical.slice(whitespaceEnd);
  const separated = whitespaceEnd > wordsEnd && (suffix === '' || suffix.startsWith('[') || suffix.startsWith('<!--'));
  const editableEnd = separated ? whitespaceEnd : wordsEnd;
  const replacement = separated && suffix !== '' && text !== '' && !/\s$/.test(text) ? `${text} ` : text;
  return replaceRange(body, start + contentStart, start + editableEnd, replacement);
}

/** AV rows grouped under their segment headings, with the opening lines first. */
export function avLineEditSections(body: string, vocabulary?: readonly string[]): readonly LineEditSection[] {
  const rows = avLineEditRows(body, vocabulary);
  const byLine = new Map(rows.map((row) => [row.line, row]));
  const sections: { id: string; title: string; rows: LineEditRow[] }[] = [{ id: 'opening', title: '', rows: [] }];
  body.split('\n').forEach((raw, index) => {
    const line = index + 1;
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (/^##(?:\s|$)/.test(text.trimStart())) {
      sections.push({ id: `segment-${line}`, title: text.trimStart().slice(2).trim(), rows: [] });
      return;
    }
    const row = byLine.get(line);
    if (row !== undefined) sections[sections.length - 1]!.rows.push(row);
  });
  return sections.filter((section) => section.rows.length > 0);
}

/** Ink's speakable lines in body order. The parser's offsets are into the body itself. */
export function inkLineEditRows(body: string): readonly LineEditRow[] {
  return parseInk(body).lines.map((line) => ({
    key: `${line.kind}:${line.line}`,
    line: line.line,
    role: line.kind,
    ...(line.speaker === null ? {} : { label: line.speaker }),
    text: line.text,
    ...(line.lineId === null ? {} : { lineId: line.lineId }),
    minted: line.lineId !== null,
  }));
}

/** Ink's speakable lines grouped by their knot or stitch, root first, for the line editor's sections. */
export function inkLineEditSections(body: string): readonly LineEditSection[] {
  const parsed = parseInk(body);
  const names = new Map(parsed.graph.nodes.map((node) => [node.id, node.name || node.id]));
  const sections = new Map<string, LineEditRow[]>();
  for (const line of parsed.lines) {
    const rows = sections.get(line.node) ?? [];
    rows.push(inkRowOf(line));
    sections.set(line.node, rows);
  }
  return parsed.graph.nodes.flatMap((node) => {
    const rows = sections.get(node.id) ?? [];
    return rows.length === 0 ? [] : [{ id: node.id, title: names.get(node.id) ?? node.id, rows }];
  });
}

function inkRowOf(line: DialogueLine): LineEditRow {
  return {
    key: `${line.kind}:${line.line}`,
    line: line.line,
    role: line.kind,
    ...(line.speaker === null ? {} : { label: line.speaker }),
    text: line.text,
    ...(line.lineId === null ? {} : { lineId: line.lineId }),
    minted: line.lineId !== null,
  };
}

/** Replaces only the speakable span of one Ink row; its speaker, conditions, tags, divert and id stay byte-for-byte. The row kind distinguishes a choice label from a spoken tail on the same physical line. */
export function replaceInkLineText(body: string, line: number, text: string, role?: string): string | null {
  const found = parseInk(body).lines.find((item) => item.line === line && (role === undefined || item.kind === role));
  if (found === undefined) return null;
  let whitespaceEnd = found.to;
  while ((body[whitespaceEnd] === ' ' || body[whitespaceEnd] === '\t') && whitespaceEnd < body.length) whitespaceEnd += 1;
  const newline = body.indexOf('\n', whitespaceEnd);
  const suffix = body.slice(whitespaceEnd, newline < 0 ? body.length : newline);
  const separated = whitespaceEnd > found.to && (suffix === '' || suffix.startsWith('#') || suffix.startsWith('->') || suffix.startsWith(']'));
  const editableEnd = separated ? whitespaceEnd : found.to;
  const replacement = separated && suffix !== '' && text !== '' && !/\s$/.test(text) ? `${text} ` : text;
  return replaceRange(body, found.from, editableEnd, replacement);
}
