/**
 * The fixture format (csl.md §6): Caotang's own corpus, in the shape the CSL test suite uses so a later conformance run is a
 * loader change, not a redesign. A fixture is sections delimited by `>>===== NAME =====>>` and `<<===== NAME =====<<`:
 * `MODE`, `RESULT`, and `CSL` and/or `INPUT` (and `LOCALE` where a mode reads one).
 */

export interface Fixture {
  readonly mode: string;
  readonly sections: Readonly<Record<string, string>>;
  readonly result: string;
}

const OPEN = /^>>=+ *([A-Z-]+) *=+>>\s*$/;
const CLOSE = /^<<=+ *([A-Z-]+) *=+<<\s*$/;

/** Parse one fixture file. Throws on a malformed file: a fixture is test data, and a broken one must fail loudly. */
export function parseFixture(text: string): Fixture {
  const sections: Record<string, string> = {};
  let open: string | undefined;
  let lines: string[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const start = OPEN.exec(line);
    const end = CLOSE.exec(line);
    if (open === undefined) {
      if (start?.[1] !== undefined) {
        open = start[1];
        lines = [];
      } else if (line.trim() !== '') throw new Error(`Text outside a section: ${line}`);
    } else if (end?.[1] !== undefined) {
      if (end[1] !== open) throw new Error(`Section ${open} closed as ${end[1]}`);
      if (sections[open] !== undefined) throw new Error(`Section ${open} appears twice`);
      sections[open] = lines.join('\n');
      open = undefined;
    } else lines.push(line);
  }
  if (open !== undefined) throw new Error(`Section ${open} is never closed`);
  const mode = sections['MODE']?.trim();
  const result = sections['RESULT'];
  if (mode === undefined || mode === '') throw new Error('The fixture has no MODE');
  if (result === undefined) throw new Error('The fixture has no RESULT');
  return { mode, sections, result };
}
