/**
 * The novelWriter document parser (#294): one `content/<handle>.nwd` text turned into segments at its `#`/`##`/`###`
 * headings. Each segment carries the `@key: values` references and `@tag:` declaration that follow it, its `%`
 * comments (footnotes, a synopsis, short notes), the `%~` ignored-line count and its body lines; document-wide
 * `% Footnote` comments apply to every segment.
 */

export interface Segment {
  level: 0 | 1 | 2 | 3;
  title: string;
  synopsis: string;
  notes: string[];
  refs: Map<string, string[]>;
  footnotes: Map<string, string>;
  ignored: number;
  tag?: { key: string; display?: string };
  bodyLines: string[];
}

const normLines = (text: string): string[] => text.replace(/\r\n?/g, '\n').split('\n');

/** Parse one document's text into heading-led segments. */
export function parseDocument(text: string): Segment[] {
  const segments: Segment[] = [];
  const documentFootnotes = new Map<string, string>();
  for (const line of normLines(text)) {
    const footnote = /^%\s*Footnote\.([^:\s]+)\s*:\s*(.*)$/i.exec(line);
    if (footnote !== null) documentFootnotes.set(footnote[1] ?? '', footnote[2] ?? '');
  }
  let current: Segment = { level: 0, title: '', synopsis: '', notes: [], refs: new Map(), footnotes: new Map(), ignored: 0, bodyLines: [] };
  const push = (): void => {
    if (current.level !== 0 || current.title !== '' || current.bodyLines.some((line) => line.trim() !== '') || current.synopsis !== '' || current.notes.length > 0 || current.refs.size > 0 || current.tag !== undefined || current.ignored > 0) segments.push(current);
  };
  for (const raw of normLines(text)) {
    if (raw.startsWith('%%~')) continue;
    if (/^%~/.test(raw)) {
      current.ignored += 1;
      continue;
    }
    const heading = /^(#{1,3})!?\s+(.+?)\s*$/.exec(raw);
    if (heading !== null) {
      push();
      current = { level: heading[1]!.length as 1 | 2 | 3, title: heading[2]!, synopsis: '', notes: [], refs: new Map(), footnotes: new Map(), ignored: 0, bodyLines: [] };
      continue;
    }
    const reference = /^@([A-Za-z]+)\s*:\s*(.+?)\s*$/.exec(raw);
    if (reference !== null) {
      const key = reference[1]!.toLowerCase();
      const values = reference[2]!.split(',').map((value) => value.trim()).filter((value) => value !== '');
      if (key === 'tag') {
        const [tag, display] = reference[2]!.split('|').map((value) => value.trim());
        if (tag !== undefined && tag !== '') current.tag = { key: tag, ...(display === undefined || display === '' ? {} : { display }) };
      } else if (values.length > 0) current.refs.set(key, values);
      continue;
    }
    const comment = /^%\s*(.*)$/.exec(raw);
    if (comment !== null) {
      const textComment = comment[1] ?? '';
      const footnote = /^Footnote\.([^:\s]+)\s*:\s*(.*)$/i.exec(textComment);
      if (footnote !== null) current.footnotes.set(footnote[1] ?? '', footnote[2] ?? '');
      else {
        const special = /^(Synopsis|Short)\s*:\s*(.*)$/i.exec(textComment);
        if (special !== null) current.synopsis = special[2] ?? '';
        else if (textComment.trim() !== '') current.notes.push(textComment.trim());
      }
      continue;
    }
    current.bodyLines.push(raw);
  }
  push();
  if (documentFootnotes.size > 0) {
    for (const segment of segments) segment.footnotes = new Map([...documentFootnotes, ...segment.footnotes]);
  }
  return segments;
}
