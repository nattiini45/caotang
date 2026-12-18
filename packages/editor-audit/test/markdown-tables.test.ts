/**
 * Every markdown table in `docs/` still renders: each row's cell count against its own table's delimiter row
 * (`table.align.length`), read by the pinned GFM parser rather than a hand-written splitter, because the question is
 * "does this render". Over-wide rows lose text (GFM discards the excess cells); under-wide rows render an empty cell.
 *
 * It lives here because `remark-gfm` resolves only from this package, not from the repo root.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Nodes, Table, TableCell, TableRow } from 'mdast';

const repoRoot = resolve(__dirname, '../../..');

const parser = unified().use(remarkParse).use(remarkGfm);

interface Misfit {
  /** `file:line`, as a reader would be told. */
  where: string;
  /** The table's own column count — from its delimiter row. */
  width: number;
  /** What the row actually carries. */
  cells: number;
  /** Characters GFM drops on the floor. Zero for an under-wide row. */
  lost: number;
}

interface Report {
  tables: number;
  rows: number;
  misfits: Misfit[];
}

/** Every `table` node, at any depth. */
function tablesIn(node: Nodes): Table[] {
  if (node.type === 'table') return [node];
  if (!('children' in node) || !Array.isArray(node.children)) return [];
  return node.children.flatMap((child) => tablesIn(child as Nodes));
}

const rowCells = (row: TableRow): TableCell[] => row.children.filter((c) => c.type === 'tableCell');

/** A cell's rendered text, which is what the discarded cells take with them. */
const cellText = (cell: TableCell): string =>
  cell.children.map((child) => ('value' in child ? child.value : '')).join('');

/** Scan one markdown file — the same function the corpus and every control below run through. */
function scan(path: string, display: string): Report {
  const tree = parser.parse(readFileSync(path, 'utf8'));
  const misfits: Misfit[] = [];
  let tables = 0;
  let rows = 0;

  for (const table of tablesIn(tree)) {
    tables += 1;
    // The delimiter row (`align`), not the header, so a header that disagrees with its delimiter is not absorbed.
    const width = (table.align ?? []).length;
    for (const row of table.children.filter((r): r is TableRow => r.type === 'tableRow')) {
      rows += 1;
      const cells = rowCells(row);
      if (cells.length === width) continue;
      const lost =
        cells.length > width
          ? cells.slice(width).reduce((sum, cell) => sum + cellText(cell).length, 0)
          : 0;
      misfits.push({ where: `${display}:${row.position?.start.line ?? 0}`, width, cells: cells.length, lost });
    }
  }
  return { tables, rows, misfits };
}

/**
 * The corpus, enumerated by git: tracked and untracked-but-not-ignored paths, so the current change's own edits are seen.
 * `-z` gives NUL-separated forward-slash paths on every platform.
 */
function corpus(): { path: string; display: string }[] {
  const out = execFileSync('git', ['ls-files', '-z', '-c', '-o', '--exclude-standard', '--', 'docs'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  return out
    .split('\0')
    .filter((p) => p.endsWith('.md'))
    .map((p) => ({ path: join(repoRoot, p), display: p }));
}

// Controls go to the OS temp dir, never into the repo: a fixture in `docs/` would be counted by the guard and could mask a row.
const tempDirs: string[] = [];

/** `lines` written to a real file on disk as `name`, then scanned by the same function as the corpus. */
function scanFixture(name: string, lines: readonly string[], eol = '\n'): Report {
  const dir = mkdtempSync(join(tmpdir(), 'caotang-md-tables-'));
  tempDirs.push(dir);
  const path = join(dir, name);
  writeFileSync(path, [...lines, ''].join(eol), 'utf8');
  return scan(path, name);
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe('a markdown table in docs/ renders', () => {
  const files = corpus();
  const report: Report = { tables: 0, rows: 0, misfits: [] };
  for (const file of files) {
    const one = scan(file.path, file.display);
    report.tables += one.tables;
    report.rows += one.rows;
    report.misfits.push(...one.misfits);
  }

  it('finds the corpus at all — a scan that parsed nothing must not pass', () => {
    // A broken parser import or an empty glob would produce zero misfits and a green run.
    expect(files.length, 'no markdown under docs/ was enumerated').toBeGreaterThan(20);
    expect(report.tables, 'no tables were parsed out of docs/').toBeGreaterThan(40);
    expect(report.rows, 'no table rows were parsed out of docs/').toBeGreaterThan(200);
  });

  it('has no row whose cell count contradicts its own table', () => {
    expect(
      report.misfits.map((m) => `${m.where} — ${m.cells} cells against a ${m.width}-column table`),
      'GFM discards cells past the header, so this text renders nowhere: escape the pipe (an escaped pipe is honoured inside a code span too) or close the row',
    ).toEqual([]);
  });

  it('finds a row it is told about — the corpus assertion above has a fire behind it', () => {
    // A guard proven only by a clean corpus has never been observed to fail.
    const found = scanFixture('planted.md', [
      '| # | Item |',
      '|---|---|',
      '| X1 | the one that overflows the header | the verdict GFM drops |',
    ]);
    expect(found.misfits).toHaveLength(1);
    expect(found.misfits[0]).toMatchObject({ width: 2, cells: 3, lost: 21 });
  });
});

describe('the width is the table\'s own, and the escape is honoured', () => {
  it('honours an escaped pipe inside a code span — the naive-split failure', () => {
    // A well-formed row whose cell carries `\|`; flagging it would punish the corpus for writing correct markdown.
    const found = scanFixture('escaped.md', ['| a | b |', '|---|---|', '| `x \\| y` | 2 |', '| p \\| q | 2 |']);
    expect(found.tables).toBe(1);
    expect(found.misfits, 'an escaped pipe is a literal character, not a delimiter').toEqual([]);
  });

  it('flags the same row unescaped — so the arm above is not passing by ignoring pipes', () => {
    // The discriminating pair: if this one is clean, the previous test is green for the wrong reason.
    const found = scanFixture('unescaped.md', ['| a | b |', '|---|---|', '| `x | y` | 2 |']);
    expect(found.misfits).toHaveLength(1);
    expect(found.misfits[0]).toMatchObject({ width: 2, cells: 3 });
  });

  it('flags an under-wide row as well as an over-wide one', () => {
    const found = scanFixture('under.md', ['| a | b |', '|---|---|', '| 1 |']);
    expect(found.misfits).toHaveLength(1);
    // GFM pads rather than discards, so the loss is zero, but the row still renders an empty trailing cell.
    expect(found.misfits[0]).toMatchObject({ width: 2, cells: 1, lost: 0 });
  });

  it('takes each table\'s width from its own header, never a global number', () => {
    const found = scanFixture('widths.md', [
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '| a | b | c |',
      '|---|---|---|',
      '| 1 | 2 | 3 |',
      '',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 | 3 |',
    ]);
    expect(found.tables).toBe(3);
    // Only the third table's row is wrong, measured against its own 2-column header, not the 3-column table above it.
    expect(found.misfits).toHaveLength(1);
    expect(found.misfits[0]).toMatchObject({ width: 2, cells: 3 });
  });

  it('does not treat a pipe-row stranded below a table as one of its rows', () => {
    // Only the blank line says the row is not one of this table's.
    const found = scanFixture('stranded.md', ['| a | b |', '|---|---|', '| 1 | 2 |', '', '| 1 | 2 | 3 |']);
    expect(found.tables).toBe(1);
    expect(found.misfits).toEqual([]);
  });

  it('reads CRLF, which is 40 of this repo\'s 49 markdown files', () => {
    // A well-formed three-column row in a CRLF file is clean, not under-wide.
    const found = scanFixture('crlf.md', ['| # | Item | Status |', '|---|---|---|', '| E1 | docx.js quality sufficient | answered |'], '\r\n');
    expect(found.tables).toBe(1);
    expect(found.misfits, 'a CRLF table is not a short one').toEqual([]);
  });
});
