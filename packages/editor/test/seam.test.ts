/**
 * §4's seam, its projection map and its banner. §4's round-trip sentence is read out of the spec, and
 * its two function names are run through whatever the package exports under them, over the whole §13
 * corpus. The controls: the map is measured against `serialize(doc)` (two sibling lists separate it
 * from §4's per-block concatenation); the carrier carries while `groupLossWarnings` groups; and the
 * interface is compiled by the real `tsc` in a conforming, a narrowed and a widened variant.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CORPUS } from '@caotang/editor-audit';
import type { Node as PmNode } from '@tiptap/pm/model';

import * as seam from '../src/index.js';
import type {
  LossWarning,
  LoadDiagnostics,
  ProjectionMap,
  ProjectionRun,
  RunMatch,
} from '../src/index.js';
import { createMemoryEditorApi } from './memory-api.js';

const repoRoot = resolve(__dirname, '../../..');
const specPath = join(repoRoot, 'docs/architecture/editor-engine.md');

/** §4, as the spec writes it. A boundary, not a copy of the section. */
const section4 = (): string => {
  const spec = readFileSync(specPath, 'utf8');
  const from = spec.indexOf('## 4. `EditorApi`');
  const to = spec.indexOf('## 5. Markdown pipeline');
  expect(from, '§4 not found in editor-engine.md').toBeGreaterThan(-1);
  expect(to, '§5 not found after §4').toBeGreaterThan(from);
  return spec.slice(from, to);
};

/** §4's fixture sentence, parsed into the two function names it names: the identity is read, never restated. */
const roundTripNames = (): { outer: string; inner: string } => {
  const hit = /`(\w+)\((\w+)\(o\)\) === o`/.exec(section4());
  if (!hit) throw new Error("§4 no longer states the round trip in a parseable form");
  return { outer: hit[1] as string, inner: hit[2] as string };
};

const parseable = async (input: string): Promise<PmNode> => {
  try {
    return await seam.parse(input);
  } catch {
    return null as unknown as PmNode; // a corpus entry the library cannot load is not this file's subject
  }
};

/** Every corpus entry that loads, with its projection map. */
const corpusMaps = async (): Promise<Array<{ name: string; doc: PmNode; map: ProjectionMap }>> => {
  const out: Array<{ name: string; doc: PmNode; map: ProjectionMap }> = [];
  for (const entry of CORPUS) {
    const doc = await parseable(entry.input);
    if (doc) out.push({ name: entry.name, doc, map: seam.buildProjectionMap(doc) });
  }
  return out;
};

/** `map`'s round trip is a retraction: composing it twice equals composing it once, both ways. */
const expectRetraction = (map: ProjectionMap): void => {
  const f = seam.pmFromBodyOffset;
  const g = seam.bodyOffsetFromPmPos;
  for (let o = 0; o <= map.body.length; o += 1) {
    const once = g(map, f(map, o));
    expect(g(map, f(map, once)), `offset ${o} is not a fixed point`).toBe(once);
  }
  for (let p = 0; p <= map.docSize; p += 1) {
    const once = f(map, g(map, p));
    expect(f(map, g(map, once)), `pm ${p} is not a fixed point`).toBe(once);
  }
};

describe('the projection map, measured over the whole §13 corpus', () => {
  it('locates every text leaf of every corpus entry, and degrades no block', async () => {
    // Counted first: "0 degraded" holds for a map with no blocks, and for a corpus that failed to load.
    const maps = await corpusMaps();
    let blocks = 0;
    let runs = 0;
    const degraded: string[] = [];
    for (const { name, map } of maps) {
      blocks += map.blocks.length;
      runs += map.runs.length;
      for (const index of map.unlocated) degraded.push(`${name}[${index}]`);
    }
    expect(maps.length, 'corpus entries that failed to load').toBe(CORPUS.length);
    expect(blocks, 'top-level blocks walked').toBeGreaterThan(50);
    expect(runs, 'text leaves located').toBeGreaterThan(70);
    expect(degraded, 'blocks whose runs could not be located').toEqual([]);
  });

  it('every run is the same length on both sides — the property the identity rests on', async () => {
    for (const { name, map } of await corpusMaps()) {
      for (const run of map.runs) {
        expect(run.bodyEnd - run.bodyStart, `${name} run body length`).toBe(
          run.pmTo - run.pmFrom,
        );
      }
    }
  });

  it('records WHICH locator located each run — asserted per leaf, because a total cannot see a rescue', async () => {
    // Asserted per leaf, with its text: a total is the shape a silent rescue by a later locator preserves.
    const expected: Record<string, { matched: RunMatch; text: string }[]> = {
      // remark escapes a space at a delimiter boundary, so a leaf ending in a
      // space is not the leaf's own serialization anywhere in the block.
      'nested-emphasis': [
        { matched: 'raw', text: 'outer ' },
        { matched: 'raw', text: 'inner' },
        { matched: 'raw', text: ' outer' },
      ],
      // The fence whose content is backticks: the fenced wrapper is not the leaf.
      'code-fence-longer-than-content': [{ matched: 'raw', text: '```' }],
      // A reference link saves as its written source, `[text][ref]`, which is not the leaf's own direct-link spelling.
      'link-reference': [{ matched: 'raw', text: 'text' }],
    };

    const maps = await corpusMaps();
    let standalone = 0;
    let raw = 0;
    let escaped = 0;
    for (const entry of maps) {
      const map = entry.map;
      const leaves = map.runs.map((run) => ({
        matched: run.matched,
        text: map.body.slice(run.bodyStart, run.bodyEnd),
      }));
      const nonDefault = leaves.filter((leaf) => leaf.matched !== 'standalone');
      // A fourth value would mean `locate` grew an arm the map cannot name.
      for (const leaf of leaves) {
        expect(['standalone', 'raw', 'escaped'], `${entry.name} declared locator`).toContain(
          leaf.matched,
        );
        if (leaf.matched === 'standalone') standalone += 1;
        if (leaf.matched === 'raw') raw += 1;
        if (leaf.matched === 'escaped') escaped += 1;
      }
      expect(nonDefault, `${entry.name} leaves not located by the first search`).toEqual(
        expected[entry.name] ?? [],
      );
    }

    expect(maps.length, 'corpus entries that failed to load').toBe(CORPUS.length);
    // A cross-check on the per-leaf assertions: an escape cuts a leaf into several runs, so these
    // count runs (75 / 5 / 0 with the source provenance).
    expect({ standalone, raw, escaped }).toEqual({ standalone: 75, raw: 5, escaped: 0 });
    // A `matched` hardcoded to 'standalone' passes the totals and fails these.
    expect(raw, 'leaves the first search could not find').toBeGreaterThan(0);
    expect(Object.keys(expected), 'leaves named per leaf in the test').toHaveLength(3);
  });

  it("the map's body is serialize(doc), and the block spans partition it", async () => {
    const body = '> quoted\n\n- item';
    const doc = (await seam.parse(body)) as PmNode;
    const map = seam.buildProjectionMap(doc);
    expect(map.body).toBe(seam.serialize(doc));
    // A partition: contiguous, non-overlapping, and covering the body exactly.
    expect(map.blocks[0]!.bodyStart).toBe(0);
    for (const [i, block] of map.blocks.entries()) {
      expect(block.bodyEnd).toBeGreaterThan(block.bodyStart);
      if (i > 0) expect(block.bodyStart).toBe(map.blocks[i - 1]!.bodyEnd);
    }
    expect(map.blocks[map.blocks.length - 1]!.bodyEnd).toBe(map.body.length);
  });

  it('adjacent lists: the spans follow the body, not §4\'s per-block concatenation', async () => {
    // `- a\n\n* b` is two lists; their per-block concatenation would re-parse as one, so the spans follow the body.
    const doc = (await seam.parse('- a\n\n* b')) as PmNode;
    const map = seam.buildProjectionMap(doc);
    expect(map.blocks).toHaveLength(2);
    // The two blocks' text, as the body actually spells them.
    expect(map.body.slice(map.blocks[0]!.bodyStart, map.blocks[0]!.bodyEnd)).toBe('- a\n');
    expect(map.body.slice(map.blocks[1]!.bodyStart, map.blocks[1]!.bodyEnd)).toBe('\n* b\n');
    // The runs land on the real text of each list.
    expect(map.body.slice(map.runs[1]!.bodyStart, map.runs[1]!.bodyEnd)).toBe('b');
  });
});

describe('the escape-tolerant locator, which measured zero and had never run', () => {
  // §5 escapes on the way out and the first two locators look for unescaped text, so the third is for
  // a leaf written with escapes. It never fires over the corpus, and its first construction threw
  // `SyntaxError: Nothing to repeat` for any escapable character; these ordinary shapes reach it.

  /** `locate`'s three arms over one document, and what it produced. */
  const located = async (input: string) => {
    const doc = (await seam.parse(input)) as PmNode;
    const map = seam.buildProjectionMap(doc);
    return {
      doc,
      map,
      escaped: map.runs.filter((run) => run.matched === 'escaped').length,
    };
  };

  // 2 each: a leaf with one escape is two runs with the backslash between them.
  it.each([
    ['**a\\*b** and 2. c\\*d', 2],
    ['a\\*b *2. c*', 2],
    ['**a\\[b** and 2. c\\[d', 2],
    ['**a\\~b** and 2. c\\~d', 2],
    ['**a\\`b** and 2. c\\`d', 2],
    ['**a\\{b\\}c** and 2. d\\*e', 2],
  ])('locates a leaf neither of the first two searches can find: %s', async (input, expected) => {
    const { map, escaped } = await located(input);
    // The old construction degraded the block, as an exception rather than an `unlocated`.
    expect(map.unlocated, `blocks degraded in ${input}`).toEqual([]);
    expect(escaped, `runs the escape-tolerant locator resolved in ${input}`).toBe(expected);
    // And the run it returned is a run like any other: equal length on both sides.
    for (const run of map.runs.filter((r) => r.matched === 'escaped')) {
      expect(run.bodyEnd - run.bodyStart).toBe(run.pmTo - run.pmFrom);
    }
  });

  it('no leaf text produces an invalid pattern — the construction cannot throw', async () => {
    // Every character §5 may escape. Six reach the third arm, whose construction is uniform over
    // characters; each document must yield a complete map.
    const family = [
      '**a\\*b** and 2. c\\*d',
      'a\\*b *2. c*',
      '**a\\-b** and 2. c\\-d',
      '**a\\.b** and 2. c\\.d',
      '**a\\_b** and 2. c\\_d',
      '**a\\?b** and 2. c\\?d',
      '**a\\(b** and 2. c\\(d',
      '**a\\[b** and 2. c\\[d',
      '**a\\|b** and 2. c\\|d',
      '**a\\{b** and 2. c\\{d',
      '**a\\}b** and 2. c\\}d',
      '**a\\!b** and 2. c\\!d',
      '**a\\~b** and 2. c\\~d',
      '**a\\+b** and 2. c\\+d',
      '**a\\`b** and 2. c\\`d',
      '**a\\{b\\}c** and 2. d\\*e',
    ];
    for (const input of family) {
      const { map } = await located(input);
      expect(map.unlocated, `blocks degraded in ${input}`).toEqual([]);
      // Non-vacuous: "not empty" is satisfied by a document with no text at all.
      expect(map.runs.length, `runs located in ${input}`).toBeGreaterThan(0);
    }
  });

  it('the run it returns is cut at the escape, so its body text IS its PM text — the tail is no longer short', async () => {
    // A run cut at the escape reads the same text on both sides; the backslash is the gap, which §4's clamp covers.
    const { doc, map } = await located('**a\\*b** and 2. c\\*d');
    const escaped = map.runs.filter((run) => run.matched === 'escaped');
    expect(escaped.length, 'escape-tolerant runs').toBe(2);
    // Each run's body slice is its PM text — the property the old code violated.
    for (const run of escaped) {
      expect(map.body.slice(run.bodyStart, run.bodyEnd)).toBe(
        doc.textBetween(run.pmFrom, run.pmTo),
      );
      expect(run.bodyEnd - run.bodyStart).toBe(run.pmTo - run.pmFrom);
    }
    // ` and 2. c`, the backslash, then `*d`: the escaped character keeps its own run.
    expect(escaped.map((run) => map.body.slice(run.bodyStart, run.bodyEnd))).toEqual([
      ' and 2. c',
      '*d',
    ]);
    expect(map.body.slice(escaped[0]!.bodyEnd, escaped[1]!.bodyStart)).toBe('\\');
    // The leaf's first character is located, not clamped: body 2 is PM 1.
    const strong = map.runs.filter((run) => run.matched === 'standalone');
    expect(strong.map((run) => map.body.slice(run.bodyStart, run.bodyEnd))).toEqual(['a', '*b']);
    expect(seam.pmFromBodyOffset(map, 2), 'body 2 is the leaf text `a`').toBe(1);

    // And the map on that document is still a retraction, in both directions.
    expectRetraction(map);
  });
});

/**
 * The offsets inside `run` whose character differs between the body and the document. §4's
 * retraction holds even for a consistently wrong map, so its identity is checked as a character
 * identity. It asks the run what it claims (`pmFrom + (o - bodyStart)`), not the map, or a shifted
 * run could not fail; a later test ties the two together.
 */
const disagreements = (doc: PmNode, map: ProjectionMap, run: ProjectionRun): string[] => {
  const out: string[] = [];
  for (let o = run.bodyStart; o < run.bodyEnd; o += 1) {
    const pm = run.pmFrom + (o - run.bodyStart);
    const onBody = map.body[o]!;
    const onPm = doc.textBetween(pm, pm + 1);
    if (onBody !== onPm) out.push(`body ${o} ${JSON.stringify(onBody)} -> pm ${pm} ${JSON.stringify(onPm)}`);
  }
  return out;
};

describe('a leaf carrying an escape is cut at it, and every run reads the same on both sides', () => {
  /** The row's two families: the four that escape inside strong, then the rest of ESCAPABLE_SET. */
  const FAMILY = [
    '**a\\*b** and 2. c\\*d',
    '**a\\[b** and 2. c\\[d',
    '**a\\~b** and 2. c\\~d',
    '**a\\`b** and 2. c\\`d',
    '**a\\_b** and 2. c\\_d',
    '**a\\?b** and 2. c\\?d',
    '**a\\(b** and 2. c\\(d',
    '**a\\)b** and 2. c\\)d',
    '**a\\|b** and 2. c\\|d',
    '**a\\{b** and 2. c\\{d',
    '**a\\}b** and 2. c\\}d',
    '**a\\+b** and 2. c\\+d',
    '**a\\!b** and 2. c\\!d',
    '**a\\-b** and 2. c\\-d',
    '**a\\.b** and 2. c\\.d',
  ];

  it.each(FAMILY)('every offset inside every run holds the same character on both sides: %s', async (input) => {
    const doc = (await seam.parse(input)) as PmNode;
    const map = seam.buildProjectionMap(doc);
    expect(map.unlocated, `blocks degraded in ${input}`).toEqual([]);
    // Non-vacuous: this family degrades to nothing when the construction is wrong.
    expect(map.runs.length, `runs located in ${input}`).toBeGreaterThan(1);
    const bad = map.runs.flatMap((run) => disagreements(doc, map, run));
    expect(bad, `offsets inside a run that disagree in ${input}`).toEqual([]);
  });

  it('the check can fail: a run moved one character disagrees with itself', async () => {
    const doc = (await seam.parse('**a\\*b** and 2. c\\*d')) as PmNode;
    const map = seam.buildProjectionMap(doc);
    const first = map.runs[0]!;
    expect(disagreements(doc, map, first), 'the unshifted run agrees').toEqual([]);
    // The mutation the criterion names moves `bodyStart` by one, so the longest run is used: a
    // one-character run would only become empty.
    const longest = map.runs.reduce((a, b) => (b.bodyEnd - b.bodyStart > a.bodyEnd - a.bodyStart ? b : a));
    expect(longest.bodyEnd - longest.bodyStart, 'the control needs a run longer than one').toBeGreaterThan(1);
    const shifted = { ...longest, bodyStart: longest.bodyStart + 1 };
    expect(
      disagreements(doc, map, shifted),
      'a run moved one character must disagree — if this is empty the check is vacuous',
    ).not.toEqual([]);
  });

  it('the run\'s own claim is the map\'s conversion, so the check above is about this map', async () => {
    // Inside a run the conversion's clamp is a no-op, so it must equal the run's own claim.
    for (const { name, map } of await corpusMaps()) {
      for (const run of map.runs) {
        for (let o = run.bodyStart; o < run.bodyEnd; o += 1) {
          expect(
            seam.pmFromBodyOffset(map, o),
            `${name} body ${o} inside a run`,
          ).toBe(run.pmFrom + (o - run.bodyStart));
        }
      }
    }
  });

  it('and it holds over the whole §13 corpus, whose five escaped leaves were all mis-placed before', async () => {
    let escapedLeaves = 0;
    for (const { name, doc, map } of await corpusMaps()) {
      for (const run of map.runs) {
        const bad = disagreements(doc, map, run);
        expect(bad, `offsets inside a run that disagree in ${name}`).toEqual([]);
      }
      if (map.runs.some((run) => map.body.slice(run.bodyStart, run.bodyEnd).includes('\\'))) {
        escapedLeaves += 1;
      }
    }
    // After the cut no run's body holds a backslash.
    expect(escapedLeaves, 'corpus runs whose body still holds a backslash').toBe(0);
  });
});

describe("§4's fixture sentence, read out of the spec and then obeyed", () => {
  it('§4 states the round trip this file asserts — deleting that sentence fails here', () => {
    // As shipped: the identity holds over a located run, not over every offset of every document.
    expect(section4()).toMatch(
      /`bodyOffsetFromPmPos\(pmFromBodyOffset\(o\)\) === o`/,
    );
  });

  it("the two function names in §4's sentence are the ones this package exports", () => {
    const { outer, inner } = roundTripNames();
    const exported = seam as unknown as Record<string, unknown>;
    for (const name of [outer, inner]) {
      expect(typeof exported[name], `${name} is named by §4 but not exported`).toBe('function');
    }
  });

  it('obeys it: the round trip is the identity over every located offset, whole corpus', async () => {
    // Composed from the spec's names, in the sentence's order.
    const named = roundTripNames();
    const table = seam as unknown as Record<string, (m: ProjectionMap, p: number) => number>;
    const outer = table[named.outer]!;
    const inner = table[named.inner]!;

    let checked = 0;
    for (const { name, map } of await corpusMaps()) {
      for (const run of map.runs) {
        for (let o = run.bodyStart; o < run.bodyEnd; o += 1) {
          expect(outer(map, inner(map, o)), `${name} offset ${o}`).toBe(o);
          checked += 1;
        }
      }
    }
    // Non-vacuous: the loop above is satisfied by a map with no runs.
    expect(checked).toBeGreaterThan(500);
  });

  it('pins the retraction over the WHOLE corpus, in both directions — the property §4 A1 states', async () => {
    // Three separate claims: the retraction holds at every body offset and PM position; the identity
    // holds inside every located run; and the map is not the identity everywhere (a hard break, an
    // image, a list marker or a fence breaks the bijection), which §4 does not claim.
    let bodyOffsets = 0;
    let pmPositions = 0;
    let identityFailures = 0;
    let interiorOffsets = 0;
    const f = seam.pmFromBodyOffset;
    const g = seam.bodyOffsetFromPmPos;
    for (const { name, map } of await corpusMaps()) {
      for (let o = 0; o <= map.body.length; o += 1) {
        bodyOffsets += 1;
        const once = g(map, f(map, o));
        expect(g(map, f(map, once)), `${name} offset ${o} is not a fixed point`).toBe(once);
        if (once === o) continue;
        identityFailures += 1;
        const inside = map.runs.some((r) => o >= r.bodyStart && o < r.bodyEnd);
        expect(inside, `${name} offset ${o} fails the identity outside every run`).toBe(false);
      }
      for (const run of map.runs) {
        for (let o = run.bodyStart; o < run.bodyEnd; o += 1) {
          interiorOffsets += 1;
          expect(g(map, f(map, o)), `${name} offset ${o} inside a located run`).toBe(o);
        }
      }
      for (let p = 0; p <= map.docSize; p += 1) {
        pmPositions += 1;
        const once = f(map, g(map, p));
        expect(f(map, g(map, once)), `${name} pm ${p} is not a fixed point`).toBe(once);
      }
    }
    // Ranges, not the measured figures, so a growing corpus does not fail a true property.
    expect(bodyOffsets, 'body offsets measured').toBeGreaterThan(1000);
    expect(pmPositions, 'PM positions measured').toBeGreaterThan(900);
    expect(interiorOffsets, 'offsets inside a located run').toBeGreaterThan(500);
    expect(identityFailures, 'offsets where the composition is not the identity').toBeGreaterThan(0);
  });

  it('clamps rather than throws off either end, and the composed pair is a retraction', async () => {
    // §4: offsets map to the nearest position, so out-of-range input clamps, and the round trip is
    // idempotent, `(f∘g)² = f∘g`, rather than the identity: a separator position has no body counterpart.
    const doc = (await seam.parse('line one  \nline two\n\n> quoted')) as PmNode;
    const map = seam.buildProjectionMap(doc);
    expect(seam.pmFromBodyOffset(map, -50)).toBeGreaterThanOrEqual(0);
    expect(seam.bodyOffsetFromPmPos(map, 10_000)).toBeLessThanOrEqual(map.body.length);

    expectRetraction(map);
    // And the identity, on the domain where it is claimed: inside a run.
    for (const run of map.runs) {
      for (let o = run.bodyStart; o < run.bodyEnd; o += 1) {
        expect(seam.bodyOffsetFromPmPos(map, seam.pmFromBodyOffset(map, o)), `offset ${o} in a located run`).toBe(o);
      }
    }
  });
});

describe('§4\'s carrier carries the diagnostics half of the load, unchanged', () => {
  const load = async (initialBody: string) => {
    const seen: LoadDiagnostics[] = [];
    const instance = await createMemoryEditorApi().mount({} as HTMLElement, {
      docId: 'doc-1',
      initialBody,
      onLoadDiagnostics: (d) => seen.push(d),
    });
    return { seen, instance, reference: await seam.parseWithDiagnostics(initialBody) };
  };

  it('a matched pair arrives as two nodes and groups as one entry', async () => {
    // `<span>x</span>` is two `html` nodes on one line: two in the carrier, one entry in the banner.
    const { seen, reference } = await load('a <span>x</span> b\n');
    expect(reference.warnings).toHaveLength(2);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.warnings).toHaveLength(2);
    expect(seam.groupLossWarnings(seen[0]!.warnings)).toHaveLength(1);
  });

  it('same length, same order, same positions — no merging, no reordering, no dedupe', async () => {
    const { seen, reference } = await load('| a | b |\n\n<div>raw</div>\n');
    expect(seen[0]!.warnings).toEqual(reference.warnings);
    // Ordered by position, as the parse emitted them.
    expect(seen[0]!.warnings.map((w) => w.position?.line)).toEqual(
      reference.warnings.map((w) => w.position?.line),
    );
  });

  it('DialectNotice[] travels beside the warnings, not inside them', async () => {
    const { seen, reference } = await load('* one\n* two\n');
    expect(seen[0]!.dialect).toEqual(reference.dialect);
    expect(reference.dialect.length).toBeGreaterThan(0);
    // The carrier did not flatten one into the other.
    for (const notice of seen[0]!.dialect) {
      expect(notice).not.toHaveProperty('code');
    }
    for (const warning of seen[0]!.warnings) {
      expect(warning).not.toHaveProperty('source');
      expect(warning).not.toHaveProperty('canonical');
    }
  });

  it('setContent reports again, because an agent apply is a load too', async () => {
    const { seen, instance } = await load('plain\n');
    expect(seen).toHaveLength(1);
    await instance.setContent('| a | b |\n| - | - |\n');
    expect(seen).toHaveLength(2);
    expect(seen[1]!.warnings.map((w) => w.code)).toEqual(['lossy-structure']);
  });
});

describe('the banner groups for display and says how many nodes it merged', () => {
  const warn = (code: LossWarning['code'], mdastType: string, line?: number): LossWarning => ({
    code,
    mdastType,
    ...(line === undefined ? {} : { position: { line, column: 1 } }),
    detail: `${code} ${mdastType}`,
  });

  it('a matched pair on one line is one entry reporting 2 nodes', () => {
    const groups = seam.groupLossWarnings([
      warn('unsupported-node', 'html', 1),
      warn('unsupported-node', 'html', 1),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.nodes).toBe(2);
    expect(groups[0]!.warnings).toHaveLength(2);
  });

  it('two different codes on one line stay two entries — the rejected over-merge', () => {
    // Grouping by `mdastType` alone would report two codes as one event.
    const groups = seam.groupLossWarnings([
      warn('unsupported-node', 'html', 4),
      warn('lossy-attribute', 'html', 4),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.code)).toEqual(['unsupported-node', 'lossy-attribute']);
  });

  it('the node counts sum to the input — a group reporting 1 where two warned is a lie', () => {
    const input = [
      warn('unsupported-node', 'html', 1),
      warn('unsupported-node', 'html', 1),
      warn('lossy-attribute', 'html', 1),
      warn('lossy-structure', 'table', 9),
      warn('lossy-attribute', 'html', 9),
    ];
    const groups = seam.groupLossWarnings(input);
    expect(groups.reduce((sum, g) => sum + g.nodes, 0)).toBe(input.length);
    expect(groups.flatMap((g) => g.warnings)).toHaveLength(input.length);
  });

  it('order is the order it is handed, whatever that is, and a singleton stays a singleton', () => {
    // Grouping keeps the order it is handed (the parse's order is pinned in `merged-runs.test.ts`);
    // `[9, 1]` shows it does not sort.
    const groups = seam.groupLossWarnings([
      warn('lossy-structure', 'table', 9),
      warn('unsupported-node', 'html', 1),
    ]);
    expect(groups.map((g) => g.line)).toEqual([9, 1]);
    expect(seam.groupLossWarnings([])).toEqual([]);
    expect(seam.groupLossWarnings([warn('unsupported-node', 'html', 1)])[0]!.nodes).toBe(1);
  });

  it('a warning with no position groups under a null line rather than under line 0', () => {
    // Inventing a line would be a claim about a location.
    const groups = seam.groupLossWarnings([warn('unsupported-node', 'html'), warn('unsupported-node', 'html')]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.line).toBeNull();
    expect(groups[0]!.nodes).toBe(2);
  });
});

describe('§4 through the in-memory implementation', () => {
  const mount = async (initialBody: string, extra: Record<string, unknown> = {}) => {
    const api = createMemoryEditorApi();
    return api.mount({} as HTMLElement, { docId: 'doc-1', initialBody, ...extra });
  };

  it('a new empty document mounts, because §5 says a parse cannot fail', async () => {
    // §5's load is total; `''` once threw, since §3.1's `doc` is `block+`.
    const instance = await mount('');
    expect(instance.getContent()).toBe('');
    instance.insertAtSelection('The first line.');
    expect(instance.getContent()).toBe('The first line.\n');
  });

  it('mount throws only on a bad host, and nothing else', async () => {
    await expect(
      createMemoryEditorApi().mount(null as unknown as HTMLElement, {
        docId: 'd',
        initialBody: 'x',
      }),
    ).rejects.toThrow(/programmer error/);
    // A body full of degrade constructs loads and reports (§4's error-modes clause).
    const instance = await mount('| a | b |\n| - | - |\n');
    expect(instance.getContent()).toBe('a b\n');
  });

  it('the bridge round-trips a real transaction: replaceRange lands where the offset said', async () => {
    const instance = await mount('hello world');
    instance.replaceRange({ from: 0, to: 5 }, 'goodbye');
    expect(instance.getContent()).toBe('goodbye world\n');
    expect(instance.getSelection()).toEqual({ from: 0, to: 7 });
  });

  it('the map is rebuilt on every doc change, and the second primitive proves it', async () => {
    // The stale-map case: the second primitive's offset is only correct against a
    // map built from the *edited* body, so removing the rebuild line moves text.
    const instance = await mount('hello world');
    instance.replaceRange({ from: 0, to: 5 }, 'goodbye');
    instance.revealRange({ from: 8, to: 13 });
    instance.insertAtSelection('!');
    expect(instance.getContent()).toBe('goodbye world!\n');
  });

  it('getSelection is null when collapsed and a range after revealRange', async () => {
    const instance = await mount('hello world');
    expect(instance.getSelection()).toBeNull();
    instance.revealRange({ from: 2, to: 7 });
    expect(instance.getSelection()).toEqual({ from: 2, to: 7 });
    // §4: "null when collapsed".
    instance.revealRange({ from: 3, to: 3 });
    expect(instance.getSelection()).toBeNull();
  });

  it('captureAnchor takes its revision from the store that owns it, and null without one', async () => {
    // §9: the revision comes from the store, so with none there is no anchor.
    const withoutStore = await mount('hello world');
    withoutStore.revealRange({ from: 0, to: 5 });
    expect(withoutStore.captureAnchor()).toBeNull();

    const withStore = createMemoryEditorApi({ readRevision: () => 7 });
    const instance = await withStore.mount({} as HTMLElement, {
      docId: 'doc-1',
      initialBody: 'hello world',
    });
    instance.revealRange({ from: 0, to: 5 });
    expect(instance.captureAnchor()).toEqual({
      from: 0,
      to: 5,
      exact: 'hello',
      prefix: '',
      // Read from the body projection, trailing newline included: the bytes §6's ladder re-reads.
      suffix: ' world\n',
      capturedRevision: 7,
    });
  });

  it("wordCount is §9's rule: words split on whitespace, chars the body length", async () => {
    const instance = await mount('one two  three\n\nfour\n');
    const { words, chars } = instance.wordCount();
    expect(words).toBe(4);
    expect(chars).toBe(instance.getContent().length);
    // §9 counts block text split on whitespace, and the projection's block text carries the `>` marker.
    const quoted = await mount('> quoted\n');
    expect(quoted.wordCount().words).toBe(2);
  });

  it('onChange fires once per change, and onSelectionChange reports the collapse', async () => {
    let changes = 0;
    const selections: Array<unknown> = [];
    const api = createMemoryEditorApi();
    const instance = await api.mount({} as HTMLElement, {
      docId: 'doc-1',
      initialBody: 'hello world',
      onChange: () => (changes += 1),
      onSelectionChange: (sel) => selections.push(sel),
    });
    instance.revealRange({ from: 0, to: 5 });
    instance.insertAtSelection('!');
    expect(changes).toBe(1);
    expect(selections[0]).toEqual({ from: 0, to: 5 });
  });

  it('replaceRange reads its text as body Markdown, the way the Tiptap adapter does', async () => {
    // The fixture and the product share `insertionOf`, and this pins the result the shared
    // suite could not see: a literal `*` would save as `\*Howdy\*`, which is not what was asked.
    const instance = await mount('Hello.\n');
    instance.replaceRange({ from: 0, to: 5 }, '*Howdy*');
    expect(instance.getContent()).toBe('_Howdy_.\n');
  });

  it('an offset in a heading’s leading syntax replaces the heading’s text, and adds no block', async () => {
    // Before the fix, offset 0 mapped to `-1`, and the insert was refused by the view.
    const instance = await mount('# Title\n\nSome text.\n');
    expect(() => instance.replaceRange({ from: 0, to: 1 }, 'X')).not.toThrow();
    expect(instance.getContent()).toBe('# XTitle\n\nSome text.\n');
  });
});

/**
 * Compiles three variants of `test/memory-api.ts` with the real `tsc`: conforming, narrowed (a member
 * removed) and widened (an interface member added). Each mutation asserts its marker was found. The
 * project sits in the package's own `test/` (relative imports must reach the seam; `tsconfig.json`
 * excludes it), and the exit status and the config's own diagnostics are asserted, since a rejected
 * config once read as three clean compiles.
 */
function compileInterfaceVariants(): { diagnostics: Map<string, string[]>; status: number | null } {
  const fixture = readFileSync(join(__dirname, 'memory-api.ts'), 'utf8');
  // The copy sits one directory deeper; both imports, value and type, are re-pointed.
  const SPECIFIER = "'../src/index.js'";
  const occurrences = fixture.split(SPECIFIER).length - 1;
  if (occurrences === 0) throw new Error('the fixture no longer imports ../src/index.js');
  const source = fixture.replaceAll(SPECIFIER, "'../../src/index.js'");

  const DROP = '    destroy: () => {\n      destroyed = true;\n    },\n';
  if (!source.includes(DROP)) throw new Error('narrowed variant: the destroy member moved');
  const narrowed = source.replace(DROP, '');

  const WIDEN = '): EditorApi => ({';
  if (!source.split('\n').some((line) => line.includes(WIDEN))) {
    throw new Error('widened variant: the EditorApi return annotation moved');
  }
  const widened = source
    .replace(WIDEN, '): EditorApiPlus => ({')
    .replace(
      'import type {',
      'interface EditorApiPlus extends EditorApi { zzzNotImplemented(): void }\n\nimport type {',
    );

  const dir = join(__dirname, '.tsc-control');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          lib: ['ES2023', 'DOM'],
          module: 'ESNext',
          moduleResolution: 'bundler',
          moduleDetection: 'force',
          strict: true,
          noUncheckedIndexedAccess: true,
          noUnusedLocals: true,
          noUnusedParameters: true,
          verbatimModuleSyntax: true,
          isolatedModules: true,
          skipLibCheck: true,
          noEmit: true,
          types: [],
        },
        files: ['conforms.ts', 'narrowed.ts', 'widened.ts'],
      },
      null,
      2,
    ),
  );
  writeFileSync(join(dir, 'conforms.ts'), source);
  writeFileSync(join(dir, 'narrowed.ts'), narrowed);
  writeFileSync(join(dir, 'widened.ts'), widened);

  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  let output: string;
  let status: number | null = 0;
  try {
    output = execFileSync(process.execPath, [tsc, '-p', dir], { cwd: dir, encoding: 'utf8' });
  } catch (error) {
    // Two of the three variants fail on purpose, so the status and the output are both read.
    status = (error as { status?: number }).status ?? null;
    output = String((error as { stdout?: string }).stdout ?? '') + String((error as { stderr?: string }).stderr ?? '');
  }

  const diagnostics = new Map<string, string[]>([
    ['conforms.ts', []],
    ['narrowed.ts', []],
    ['widened.ts', []],
    ['tsconfig.json', []],
  ]);
  for (const line of output.split(/\r?\n/)) {
    const hit = /^([\w.]+\.ts(?:json)?)\(\d+,\d+\): (error TS\d+: .*)$/.exec(line.trim());
    if (hit) diagnostics.get(hit[1]!)?.push(hit[2]!);
  }
  return { diagnostics, status };
}

describe('the interface is checked in both directions — criterion (c)', () => {
  const { diagnostics, status } = compileInterfaceVariants();

  afterAll(() => {
    // The broken variants must not outlive the run that made them.
    rmSync(join(__dirname, '.tsc-control'), { recursive: true, force: true });
  });

  it('the compiler ran, and it did not fail on its own configuration', () => {
    // A rejected config exits non-zero with no per-file diagnostics, which would read as a clean compile.
    expect(diagnostics.get('tsconfig.json'), 'the harness config itself failed').toEqual([]);
    expect(status, 'tsc must have exited with its compile-error status').toBe(2);
  });

  it('the in-memory implementation compiles against the shipped interface', () => {
    // What makes the next two non-vacuous; the compiler's words go in the failure message.
    const errors = diagnostics.get('conforms.ts')!;
    expect(errors, `conforms.ts: ${errors.join(' | ')}`).toEqual([]);
  });

  it('a narrowed implementation fails to compile, naming the member it dropped', () => {
    const errors = diagnostics.get('narrowed.ts')!;
    expect(errors.length, `narrowed.ts: ${errors.join(' | ')}`).toBeGreaterThan(0);
    // The named member, not merely a non-zero exit.
    expect(errors.join('\n')).toMatch(/destroy/);
  });

  it('a widened interface fails to compile, naming the member nobody implemented', () => {
    const errors = diagnostics.get('widened.ts')!;
    expect(errors.length, `widened.ts: ${errors.join(' | ')}`).toBeGreaterThan(0);
    expect(errors.join('\n')).toMatch(/zzzNotImplemented/);
  });
});
