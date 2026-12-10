/**
 * The Twee 3 container: passage headers, `StoryTitle` and `StoryData` —
 * [dialogue-narrative.md §4 (Import)](../../../docs/architecture/dialogue-narrative.md).
 */

export interface Passage {
  readonly name: string;
  readonly tags: readonly string[];
  readonly text: string;
  readonly hasMeta: boolean;
}

/** One story's passages, its title and its `StoryData`, read from Twee or from Twine HTML. */
export interface StoryInput {
  readonly passages: readonly Passage[];
  readonly title: string;
  readonly data: Record<string, unknown>;
}

export function readTwee(source: string, warnings: string[]): StoryInput {
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const raw: { header: string; body: string[] }[] = [];
  let above = false;
  for (const line of lines) {
    if (line.startsWith('::')) raw.push({ header: line.slice(2), body: [] });
    else if (raw.length > 0) raw[raw.length - 1]?.body.push(line);
    else if (line.trim() !== '') above = true;
  }
  if (above) warnings.push('Text above the first passage header was not imported.');

  const passages: Passage[] = [];
  let title = '';
  let data: Record<string, unknown> = {};
  for (const { header, body } of raw) {
    while (body.length > 0 && (body[body.length - 1] ?? '').trim() === '') body.pop();
    const text = body.join('\n');
    const head = readHeader(header, warnings);
    if (head.name === 'StoryTitle') title = text.trim();
    else if (head.name === 'StoryData') {
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
        else warnings.push('StoryData is not a JSON object and was ignored.');
      } catch {
        warnings.push('StoryData is not valid JSON and was ignored, so the story format is unknown.');
      }
    } else passages.push({ name: head.name, tags: head.tags, text, hasMeta: head.hasMeta });
  }
  return { passages, title, data };
}

/** Decodes the Twee escapes: a backslash before `[`, `]`, `{`, `}` or `\` gives that character. */
function unescapeTwee(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    const next = text[i + 1] ?? '';
    if (ch === '\\' && '[]{}\\'.includes(next) && next !== '') {
      out += next;
      i += 1;
    } else out += ch;
  }
  return out;
}

/** The index of the first `target` in `text` from `from` that no backslash escapes, or -1. */
function indexUnescaped(text: string, target: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === target) return i;
  }
  return -1;
}

/**
 * A header is a name, then an optional `[tags]`, then an optional `{json}`. A line that does not read
 * that way (an unescaped bracket in the name, a tag block never closed) is not split: the whole line is
 * the name, and a warning says so.
 */
function readHeader(header: string, warnings: string[]): { name: string; tags: string[]; hasMeta: boolean } {
  const open = Math.min(...['[', '{'].map((ch) => indexUnescaped(header, ch, 0)).map((i) => (i < 0 ? header.length : i)));
  let name = header.slice(0, open);
  let rest = header.slice(open).trim();
  let tags: string[] = [];
  let hasMeta = false;
  let ok = ![...']}'].some((ch) => indexUnescaped(name, ch, 0) >= 0);
  if (ok && rest.startsWith('[')) {
    const close = indexUnescaped(rest, ']', 1);
    if (close < 0) ok = false;
    else {
      tags = unescapeTwee(rest.slice(1, close)).split(/\s+/).filter((tag) => tag !== '');
      rest = rest.slice(close + 1).trim();
    }
  }
  if (ok && rest !== '') {
    ok = rest.startsWith('{') && rest.endsWith('}');
    hasMeta = ok;
  }
  if (!ok) {
    name = header;
    tags = [];
    hasMeta = false;
    warnings.push(`The header ":: ${header.trim()}" has a bracket that is not escaped, so the whole line is the passage name. Escape [ ] { } with a backslash.`);
  }
  return { name: unescapeTwee(name.trim()), tags, hasMeta };
}
