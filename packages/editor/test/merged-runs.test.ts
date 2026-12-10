/**
 * §3.3's merged inline run row. `_gone and _struck_ together_` loads as one `em` run and saves as a
 * single emphasis: every character intact, the run boundary gone. The construct is exact by type and
 * degrade by condition, and it loads cleanly, so it is not in `degrade.test.ts`.
 *
 * The mdast is nested, not sibling: `_a_ _b_` loses nothing, `_a *b* c_` loses a boundary. A
 * sibling-keyed check would be wrong both ways, so every test asserts the shape, and the engine's own
 * capability is asserted first.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Fragment } from '@tiptap/pm/model';
import type { Node as PmNode } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';
import { CORPUS } from '@caotang/editor-audit';

import {
  DEGRADE_MDAST_TYPES,
  EXACT_CLASS_MDAST_TYPES,
  groupLossWarnings,
  parseWithDiagnostics,
  caotangSchema,
  serialize,
} from '../src/index.js';

/** §13's own entry, by name. A rename fails here rather than testing nothing. */
const corpusEntry = (name: string) => {
  const entry = CORPUS.find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`no §13 corpus entry named ${name}`);
  return entry;
};

/** §13's `strike-in-emphasis` — the entry whose sweep *found* this defect. */
const MERGED = corpusEntry('strike-in-emphasis');

/** `code:mdastType` per warning, the form §3.3's banner groups by. */
const codes = (warnings: { code: string; mdastType: string }[]): string[] =>
  warnings.map((w) => `${w.code}:${w.mdastType}`);

/** Every text node with its mark names, so a run count also says which marks survived. */
const textRuns = (doc: PmNode): string[] => {
  const runs: string[] = [];
  doc.descendants((node) => {
    if (node.isText) runs.push(`${node.text}[${node.marks.map((m) => m.type.name).sort().join(',')}]`);
  });
  return runs;
};

/** The runs that carry at least one mark — the ones a merge would eat. */
const markedRuns = (doc: PmNode): string[] =>
  textRuns(doc).filter((run) => /\[.+\]/.test(run));

describe('the engine cannot hold the shape this row would preserve', () => {
  // The capability first: the engine coalesces same-mark runs, and mixed marks are the control.
  it('coalesces three adjacent same-mark runs into one, and keeps three mixed ones', () => {
    const em = caotangSchema.marks.em!.create();
    const same = caotangSchema.nodes.paragraph!.create(
      null,
      Fragment.fromArray([
        caotangSchema.text('a', [em]),
        caotangSchema.text('b', [em]),
        caotangSchema.text('c', [em]),
      ]),
    );
    // `textContent` is the join, so one run with all three characters is the collapse.
    expect(same.childCount).toBe(1);
    expect(same.textContent).toBe('abc');

    const mixed = caotangSchema.nodes.paragraph!.create(
      null,
      Fragment.fromArray([
        caotangSchema.text('a', [em]),
        caotangSchema.text('b', [caotangSchema.marks.strong!.create()]),
        caotangSchema.text('c', [em]),
      ]),
    );
    // The control: 3 here is a measurement of preservation.
    expect(mixed.childCount).toBe(3);
  });

  it('refuses the empty separator that would otherwise split two same-mark runs', () => {
    // The one workaround the engine might offer for splitting a coalesced run.
    expect(() =>
      caotangSchema.nodes.paragraph!.create(
        null,
        Fragment.fromArray([
          caotangSchema.text('a', [caotangSchema.marks.em!.create()]),
          caotangSchema.text('', []),
          caotangSchema.text('b', [caotangSchema.marks.em!.create()]),
        ]),
      ),
    ).toThrow(RangeError);
  });
});

describe('§3.3 declares the row, and §3.3 is the contract', () => {
  // Read out of the spec: the row exists, carries `degrade` and the code, and sits beside the table row.
  it('has a degrade row with `lossy-structure`, next to the `table` row that shares the code', () => {
    const spec = readFileSync(resolve(__dirname, '../../../docs/architecture/editor-engine.md'), 'utf8');
    const section = spec.slice(
      spec.indexOf('### 3.3 mdast handler table'),
      spec.indexOf('## 4. `EditorApi`'),
    );
    expect(section.length).toBeGreaterThan(0);

    const rows = section
      .split('\n')
      .filter((line) => line.startsWith('|') && !/^\|[\s|:-]+\|$/.test(line.trim()))
      .map((line) => line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim()));

    const merged = rows.find(
      (cells) => (cells[0] ?? '').includes('nested inside the same mark'),
    );
    expect(merged, '§3.3 has no row for a mark nested inside the same mark').toBeDefined();
    // The class, the code, and that it is a condition rather than a type.
    expect((merged![2] ?? '').replace(/\*\*/g, '')).toBe('degrade');
    expect(merged![3]).toContain('lossy-structure');
    for (const type of ['emphasis', 'strong', 'delete']) {
      expect(merged![0]).toContain(`\`${type}\``);
    }

    // Beside the block-level row with the same code: the same shape of loss, every character kept.
    const tableRow = rows.find((cells) => (cells[0] ?? '').includes('`table`'));
    expect(tableRow![3]).toContain('lossy-structure');
    expect(rows.indexOf(tableRow!)).toBeLessThan(rows.indexOf(merged!));
  });

  it('keeps the three types in the exact class, so §3.3\'s exact-content row still holds', () => {
    // Filed as a type, every ordinary italic would warn.
    for (const type of ['emphasis', 'strong', 'delete']) {
      expect([...EXACT_CLASS_MDAST_TYPES]).toContain(type);
      // …and not in the per-type degrade list, which `dialect.ts` reads as its skip set.
      expect([...DEGRADE_MDAST_TYPES]).not.toContain(type);
    }
  });
});

describe('the load declares the loss', () => {
  it('warns exactly once for the corpus entry, and the save does not move', async () => {
    // Read from §13, so the reason the round trip differs is a fact about the corpus.
    expect(MERGED.expect).toBe('degrade');
    expect(MERGED.input).toBe('_gone and _struck_ together_');

    const before = await parseWithDiagnostics(MERGED.input);
    // Exactly one: the same loss three times is a count no writer can act on.
    expect(codes(before.warnings)).toEqual(['lossy-structure:emphasis']);
    // The inner run's own start, not the paragraph's.
    expect(before.warnings[0]!.position).toEqual({ line: 1, column: 11 });

    const after = await parseWithDiagnostics(MERGED.input);
    // The fix is a declaration, so the save must not move.
    expect(serialize(after.doc)).toBe(serialize(before.doc));
    expect(serialize(after.doc)).toBe('_gone and struck together_\n');
  });

  it('asserts the round trip is NOT byte-identical, so the loss cannot pass as exact', async () => {
    // A negative assertion of its own: "the corpus says degrade" and "the bytes differ" are two claims.
    const { doc } = await parseWithDiagnostics(MERGED.input);
    const saved = serialize(doc);
    expect(saved).not.toBe(MERGED.input);
    // …and the difference is exactly the two former run boundaries.
    expect(saved.trimEnd()).toBe('_gone and struck together_');
  });

  it('a document with a single emphasis emits nothing', async () => {
    // The ordinary case: a banner on every italic.
    const { warnings } = await parseWithDiagnostics('_gone_\n');
    expect(warnings).toEqual([]);
  });

  it('mixed marks emit nothing and keep their runs', async () => {
    // The control that makes the single-emphasis case meaningful.
    const { doc, warnings } = await parseWithDiagnostics('*a* **b** *c*');
    expect(warnings).toEqual([]);
    // Three marked runs: the spaces are unmarked text, so `childCount` would pass on a merged document.
    expect(markedRuns(doc)).toEqual(['a[em]', 'b[strong]', 'c[em]']);
  });
});

describe('the condition is nesting, and the controls are what prove it', () => {
  it('warns on `strong` and on `delete` nesting, the other two types the row names', async () => {
    // A rule keyed on `emphasis` alone would miss these.
    expect(codes((await parseWithDiagnostics('**a **b** c**')).warnings)).toEqual([
      'lossy-structure:strong',
    ]);
    expect(codes((await parseWithDiagnostics('~~a ~~b~~ c~~')).warnings)).toEqual([
      'lossy-structure:delete',
    ]);
  });

  it('stays silent for sibling marks, which lose nothing', async () => {
    // The false-positive control: siblings separated by a text node merge nothing.
    for (const body of ['_a_ _b_', '*a* *b*', '**a** **b**', '~~a~~ ~~b~~']) {
      const { warnings, doc } = await parseWithDiagnostics(body);
      expect(codes(warnings), body).toEqual([]);
      // So "no warning" means "nothing was lost", not "nothing was looked at".
      expect(markedRuns(doc), body).toHaveLength(2);
    }
  });

  it('reaches an ancestor that is two levels up, where the mark is applied anyway', async () => {
    // The inner `emphasis` sits under a `link`, so a `parent.type` check is not enough; it is erased.
    const body = '_a [b _c_ d](u) e_';
    const { doc, warnings } = await parseWithDiagnostics(body);
    expect(codes(warnings)).toEqual(['lossy-structure:emphasis']);
    // Three runs: "a " and " e" keep theirs, while "b ", "c" and " d" became one `em`+`link` run.
    expect(markedRuns(doc)).toEqual(['a [em]', 'b c d[em,link]', ' e[em]']);
    expect(serialize(doc)).toBe('_a [b c d](u) e_\n');
  });

  it('stays silent when the two nested marks are different', async () => {
    // Different nested marks are both kept.
    for (const body of ['_a **b** c_', '**a *b* c**', '*a **b** c*']) {
      const { warnings, doc } = await parseWithDiagnostics(body);
      expect(codes(warnings), body).toEqual([]);
      // Three runs, which is the claim the warning would have contradicted.
      expect(markedRuns(doc), body).toHaveLength(3);
    }
  });

  it('stays silent on `***x***`, where both marks are kept and only the spelling moves', async () => {
    // A different mark set, re-spelled by the save: the dialect channel's, not this one's.
    const { doc, warnings, dialect } = await parseWithDiagnostics('***x***');
    expect(warnings).toEqual([]);
    expect(markedRuns(doc)).toEqual(['x[em,strong]']);
    // The two channels stay disjoint: a loss is not a re-spelling.
    expect(dialect).toHaveLength(1);
  });

  it('does not touch the dialect channel, and `strike-in-emphasis` stays in its sweep', async () => {
    // The fix moves it between channels, not lists: it stays on `dialect.test.ts`'s sweep.
    const { warnings, dialect } = await parseWithDiagnostics(MERGED.input);
    expect(codes(warnings)).toEqual(['lossy-structure:emphasis']);
    expect(dialect).toEqual([]);
  });
});

describe('the warning is derived per load, like every other one', () => {
  it('is stable across two loads of the same body with an unrelated load between them', async () => {
    // A module-level collector passes every single-parse assertion and fails this one.
    const body = '_a _b_ c_ and _d _e_ f_';
    const first = await parseWithDiagnostics(body);
    expect(codes(first.warnings)).toEqual(['lossy-structure:emphasis', 'lossy-structure:emphasis']);

    // An unrelated load between the two, so a shared array would show it.
    await parseWithDiagnostics('| a | b |\n|---|---|\n| c | d |\n');

    const second = await parseWithDiagnostics(body);
    expect(second.warnings).toEqual(first.warnings);
    expect(codes(second.warnings)).toEqual([
      'lossy-structure:emphasis',
      'lossy-structure:emphasis',
    ]);
  });

  it('counts one warning per lost boundary, not one per paragraph', async () => {
    // One per erasure, with the positions that let a writer find both.
    const { warnings } = await parseWithDiagnostics('_a _b_ c_\n\n_d _e_ f_\n');
    expect(warnings).toHaveLength(2);
    expect(warnings.map((w) => w.position)).toEqual([
      { line: 1, column: 4 },
      { line: 3, column: 4 },
    ]);
  });

  it('every warning carries the five §3.3 fields, and the detail says what was kept', async () => {
    // The banner sentence says which half survived.
    const { warnings } = await parseWithDiagnostics(MERGED.input);
    const [warning] = warnings;
    expect(Object.keys(warning!).sort()).toEqual(
      ['code', 'detail', 'mdastType', 'position'].sort(),
    );
    expect(warning!.detail).toContain('merged');
    expect(warning!.detail).toContain('not stored in v0.1');
  });
});

describe('merged runs: three measurements that used to live only in prose', () => {
  it('the array is handlers-then-structural, and the banner shows it', async () => {
    // The walk runs after the compile, so its warnings land at the end of the array whatever the
    // document order.
    const body = '_gone and _struck_ together_\n\nplain\n\n<div>x</div>\n';
    const { warnings } = await parseWithDiagnostics(body);
    expect(codes(warnings)).toEqual([
      'unsupported-node:html',
      'lossy-structure:emphasis',
    ]);
    expect(warnings.map((w) => w.position?.line)).toEqual([5, 1]);
    // The banner preserves what it is handed (no merging, no reordering, no dedupe), so line 5 shows first.
    expect(groupLossWarnings(warnings).map((g) => g.line)).toEqual([5, 1]);
  });

  it('a nested run silences the dialect notice for a block whose spelling also moves', async () => {
    // `dialect.ts` suppresses a block's notice when it carries a loss warning, and this row's loss
    // does not explain the whole change. Pinned so the fix is visible when it lands.
    const { doc, warnings, dialect } = await parseWithDiagnostics(
      '*gone and _struck_ together*',
    );
    // Both changes are real: `*` is not §5's canonical `_`, and the inner boundary is gone.
    expect(serialize(doc)).toBe('_gone and struck together_\n');
    expect(codes(warnings)).toEqual(['lossy-structure:emphasis']);
    // …and only one is declared. This test is expected to go red when that is fixed.
    expect(dialect).toEqual([]);

    // Both halves alone: the canonical spelling with a nested run gets no notice, the foreign one does.
    expect((await parseWithDiagnostics('*emphasized*')).dialect).toHaveLength(1);
    expect((await parseWithDiagnostics(MERGED.input)).dialect).toHaveLength(0);

    // Block-scoped, in both orders: one paragraph is under-declared, not the file.
    for (const body of [
      '*foreign*\n\n_gone and _struck_ together_\n',
      '_gone and _struck_ together_\n\n*foreign*\n',
    ]) {
      expect((await parseWithDiagnostics(body)).dialect, body).toHaveLength(1);
    }
  });

  it('two references to the same target coalesce too, and only the attribute row declares it', async () => {
    // A reference link carries its own source's id, so two references are two marks: nothing merges.
    const { doc, warnings } = await parseWithDiagnostics('[a][x][a][x]\n\n[x]: u\n');
    expect(markedRuns(doc)).toEqual(['a[link]', 'a[link]']);
    expect(serialize(doc)).toBe('[a][x][a][x]\n\n[x]: u\n');
    expect(warnings).toEqual([]);
    // Two *different* targets are the control: nothing merges there either.
    const split = await parseWithDiagnostics('[a][x][a][y]\n\n[x]: u\n[y]: v\n');
    expect(serialize(split.doc)).toBe('[a][x][a][y]\n\n[x]: u\n[y]: v\n');
    // Two direct links to one target do merge, which is the attribute row's claim.
    const direct = await parseWithDiagnostics('[a](u)[a](u)\n');
    expect(markedRuns(direct.doc)).toEqual(['aa[link]']);
  });
});
