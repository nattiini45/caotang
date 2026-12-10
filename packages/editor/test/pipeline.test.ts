/**
 * §5's load/save pair, on the constructs §3.3 calls exact. §3.3 sets two bars: byte-identity for the
 * exact class in §5's canonical spelling (group 1), and determinism with canonical output for exact
 * content §5 re-spells (group 2). The named subset covers every §3.1 node and §3.2 mark (the audit's
 * corpus is the full result table). The GFM control shows a chain without `remarkGfm` throwing on
 * serialize and leaving the `strike` mark out on parse (§2 finding F2).
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { fromProseMirror, remarkProseMirror } from '@handlewithcare/remark-prosemirror';
import type { Node as PmNode } from '@tiptap/pm/model';
import type { Root as MdastRoot } from 'mdast';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  CANONICAL_STRINGIFY_OPTIONS,
  EXACT_CLASS_MDAST_TYPES,
  SPEC_STRINGIFY_OPTIONS,
  createParseHandlers,
  canonicalizeBody,
  canonicalizeBodyWithWarnings,
  createSerializeHandlers,
  insertionOf,
  parse,
  parseWithDiagnostics,
  caotangSchema,
  serialize,
} from '../src/index.js';

const roundTrip = async (body: string): Promise<string> => serialize(await parse(body));

/** The mdast tree the shipped serialize handlers build, for a chain the test assembles itself. */
const mdastOf = (pm: PmNode) => {
  const handlers = createSerializeHandlers();
  return fromProseMirror(pm, {
    schema: caotangSchema,
    nodeHandlers: handlers as never,
    markHandlers: handlers as never,
  });
};

const marksOf = (pm: PmNode): Set<string> => {
  const marks = new Set<string>();
  pm.descendants((node) => {
    for (const mark of node.marks) marks.add(mark.type.name);
  });
  return marks;
};

/**
 * Group 1 — every §3.1 node and §3.2 mark, in §5's canonical spelling.
 *
 * The empty containers are here because the audit's corpus has none: under an `inline+` content
 * expression they come back as `> \` + `>`, `- \` and `1. \` (`spec-parity.test.ts` pins that
 * counterexample). `empty-ordered-item` discriminates though the coverage guard below cannot see it;
 * `empty-heading` round-trips under either expression and is inert.
 */
const EXACT: ReadonlyArray<{ name: string; body: string }> = [
  { name: 'paragraph', body: 'plain paragraph\n' },
  { name: 'atx-heading-1', body: '# Heading one\n' },
  { name: 'atx-heading-3', body: '### Heading three\n' },
  { name: 'empty-heading', body: '#\n' },
  { name: 'blockquote', body: '> quoted line\n' },
  { name: 'empty-blockquote', body: '>\n' },
  { name: 'bullet-dash', body: '- one\n- two\n' },
  { name: 'empty-list-item', body: '-\n' },
  { name: 'ordered-dot', body: '1. one\n2. two\n' },
  { name: 'empty-ordered-item', body: '1.\n' },
  { name: 'ordered-start-3', body: '3. three\n' },
  { name: 'scene-separator', body: '***\n' },
  { name: 'code-fenced', body: '```js\nconst a = 1;\n```\n' },
  { name: 'code-fence-no-lang', body: '```\nplain\n```\n' },
  { name: 'hard-break-two-space', body: 'line one  \nline two\n' },
  { name: 'image', body: '![alt text](img/scene.png)\n' },
  { name: 'emphasis-underscore', body: '_emphasis_\n' },
  { name: 'strong', body: '**strong**\n' },
  { name: 'strike-gfm', body: '~~struck~~\n' },
  { name: 'inline-code', body: '`inline code`\n' },
  { name: 'link-inline', body: '[link text](https://caotang.app)\n' },
  { name: 'link-title', body: '[link text](https://caotang.app "Title")\n' },
  // §3.4 (#270): footnotes in the canonical spelling — notes at the end in reading order,
  // numeric labels as positions, named labels kept.
  { name: 'footnote-numeric', body: 'Text[^1] and more[^2].\n\n[^1]: One.\n\n[^2]: Two.\n' },
  { name: 'footnote-named', body: 'A[^note] and B[^2].\n\n[^note]: Named.\n\n[^2]: Two.\n' },
  { name: 'footnote-multi-paragraph', body: 'Text[^1].\n\n[^1]: First paragraph.\n\n    Second paragraph.\n' },
  { name: 'footnote-empty-note', body: 'Text[^1].\n\n[^1]:\n' },
  { name: 'footnote-unreferenced', body: 'Text.\n\n[^1]: Nothing points here.\n' },
  { name: 'footnote-scene-separator', body: 'One[^1].\n\n***\n\nTwo[^2].\n\n[^1]: First.\n\n[^2]: Second.\n' },
  { name: 'footnote-in-note', body: 'Main[^a].\n\n[^a]: Note with a note[^b].\n\n[^b]: Inner.\n' },
];

/** Group 2 — exact content, §5 re-spells the syntax, output is canonical. */
const RESPELLED: ReadonlyArray<{ name: string; body: string; expected: string }> = [
  { name: 'bullet-star → dash', body: '* one\n* two\n', expected: '- one\n- two\n' },
  { name: 'ordered-paren → dot', body: '1) one\n', expected: '1. one\n' },
  { name: 'strong-underscore → asterisk', body: '__strong__\n', expected: '**strong**\n' },
  { name: 'emphasis-asterisk → underscore', body: '*em*\n', expected: '_em_\n' },
  { name: 'tilde-fence → backtick-fence', body: '~~~\nplain\n~~~\n', expected: '```\nplain\n```\n' },
  { name: 'dashes-rule → stars-rule', body: '---\n', expected: '***\n' },
  { name: 'backslash-break → two-space-break', body: 'line one\\\nline two\n', expected: 'line one  \nline two\n' },
  // §3.4 (#270): a foreign footnote layout is re-spelled once.
  { name: 'footnote numbering → reading order', body: 'X[^2] and Y[^1]\n\n[^1]: one\n\n[^2]: two\n', expected: 'X[^1] and Y[^2]\n\n[^1]: two\n\n[^2]: one\n' },
  { name: 'footnote definition mid-text → end', body: 'X[^1]\n\n[^1]: one\n\nMore text.\n', expected: 'X[^1]\n\nMore text.\n\n[^1]: one\n' },
  { name: 'footnote in a block quote → end', body: '> X[^1]\n>\n> [^1]: in quote\n', expected: '> X[^1]\n\n[^1]: in quote\n' },
  { name: 'footnote duplicate definition → its own note', body: 'X[^1]\n\n[^1]: one\n\n[^1]: dup\n', expected: 'X[^1]\n\n[^1]: one\n\n[^1-2]: dup\n' },
  { name: 'footnote reference without a note → escaped text', body: 'Text[^1] no note\n', expected: 'Text\\[^1] no note\n' },
];

describe('§5 · the exact class round-trips byte-identically', () => {
  for (const { name, body } of EXACT) {
    it(name, async () => {
      expect(await roundTrip(body)).toBe(body);
    });
  }

  it('the subset covers every §3.1 node and every §3.2 mark — measured on the docs it produces', async () => {
    // Measured on the documents group 1 produces, so a node §3.1 gains shows up as a missing name.
    const nodes = new Set<string>();
    const marks = new Set<string>();
    for (const { body } of EXACT) {
      const pm = await parse(body);
      // `descendants` skips the node itself, so `doc` is added by hand.
      nodes.add(pm.type.name);
      pm.descendants((node) => {
        nodes.add(node.type.name);
        for (const mark of node.marks) marks.add(mark.type.name);
      });
    }
    expect([...nodes].sort()).toEqual(Object.keys(caotangSchema.nodes).sort());
    expect([...marks].sort()).toEqual(Object.keys(caotangSchema.marks).sort());
  });
});

describe('§5 · syntax normalization, which is the other half of §3.3', () => {
  for (const { name, body, expected } of RESPELLED) {
    it(name, async () => {
      expect(await roundTrip(body)).toBe(expected);
    });
  }

  it('the whole subset is deterministic — same input, same bytes, twice', async () => {
    for (const { name, body } of [...EXACT, ...RESPELLED]) {
      const first = await roundTrip(body);
      const second = await roundTrip(body);
      expect(second, name).toBe(first);
    }
  });
});

describe('canonicalizeBody (#950)', () => {
  it('answers the first-save spelling for foreign dialect Markdown, synchronously', () => {
    expect(canonicalizeBody('See *door* now.\n')).toBe('See _door_ now.\n');
    expect(canonicalizeBody('* one\n* two\n')).toBe('- one\n- two\n');
    expect(canonicalizeBody('one\\\ntwo\n')).toBe('one  \ntwo\n');
  });

  it('returns the loss warnings a silent string projection would hide', () => {
    const canonical = canonicalizeBodyWithWarnings('| a |\n| - |\n| b |\n');
    expect(canonical.warnings.length).toBeGreaterThan(0);
    expect(canonical.body).not.toContain('| a |');
  });

  it('keeps import picture refs and footnotes in the stored spelling', () => {
    expect(canonicalizeBody('See ![pier](import:markdown-image-0-1).\n')).toBe('See ![pier](import:markdown-image-0-1).\n');
    expect(canonicalizeBody('X[^2] and Y[^1]\n\n[^1]: one\n\n[^2]: two\n')).toBe('X[^1] and Y[^2]\n\n[^1]: two\n\n[^2]: one\n');
  });
});

describe('§5 · remark-gfm is on both chains, and the failure is reachable', () => {
  it('a GFM strike round-trips through the shipped serialize', async () => {
    // The parse side alone is not enough and the serialize side alone is not
    // enough; this is the only assertion that says both are on.
    expect(await roundTrip('~~struck~~\n')).toBe('~~struck~~\n');
  });

  it('CONTROL: without gfm on the serialize chain the same document throws', () => {
    // Built here rather than by mutating `serialize`, so the control is a fact about the library.
    const pm = caotangSchema.nodes.doc!.create(null, [
      caotangSchema.nodes.paragraph!.create(null, [
        caotangSchema.text('struck', [caotangSchema.marks.strike!.create()]),
      ]),
    ]);
    const tree = mdastOf(pm);
    expect(() =>
      unified().use(remarkStringify, { ...CANONICAL_STRINGIFY_OPTIONS }).stringify(tree),
    ).toThrow(/Cannot handle unknown node/);
    // …and the shipped chain, which differs only by `use(remarkGfm)`, does not.
    expect(serialize(pm)).toBe('~~struck~~\n');
  });

  it('CONTROL: without gfm on the parse chain the strike mark is never created', async () => {
    const load = unified()
      .use(remarkParse)
      .use(remarkProseMirror, {
        schema: caotangSchema,
        // The sink is required, and this probe has no banner to fill.
        handlers: createParseHandlers(caotangSchema, []) as never,
      });
    const tree = (await load.run(load.parse('~~struck~~\n'))) as MdastRoot;
    const pm = load.stringify(tree) as unknown as PmNode;
    const marks = marksOf(pm);
    expect([...marks]).not.toContain('strike');
    expect([...marks]).not.toContain('em');
    // With gfm the same input produces the mark, so the difference above is the plugin.
    const marks2 = marksOf(await parse('~~struck~~\n'));
    expect([...marks2]).toContain('strike');
  });
});

describe('§5 · the dialect options, including the two §5 spells that are not legal inputs', () => {
  it("§5's literal `rule`/`fence` spellings throw — kept verbatim so they stay checkable", () => {
    const pm = caotangSchema.nodes.doc!.create(null, [
      caotangSchema.nodes.horizontal_rule!.create(),
    ]);
    const tree = mdastOf(pm);
    // Not legal `Options` by design, so typed loosely and cast at the call.
    const illegal: Record<string, unknown> = { ...SPEC_STRINGIFY_OPTIONS };
    expect(() =>
      unified().use(remarkGfm).use(remarkStringify, illegal as never).stringify(tree),
    ).toThrow();
  });

  it("§5's intent holds: one character in, the three-character spelling out", () => {
    expect(CANONICAL_STRINGIFY_OPTIONS.rule).toBe('*');
    expect(CANONICAL_STRINGIFY_OPTIONS.fence).toBe('`');
    expect(CANONICAL_STRINGIFY_OPTIONS.emphasis).toBe('_');
    expect(CANONICAL_STRINGIFY_OPTIONS.strong).toBe('*');
    expect(CANONICAL_STRINGIFY_OPTIONS.bullet).toBe('-');
    expect(CANONICAL_STRINGIFY_OPTIONS.listItemIndent).toBe('one');
    // The two expansions §5 writes in prose, checked through the pipeline rather
    // than through the options object, so a library change cannot pass this.
    expect(serialize(caotangSchema.nodes.doc!.create(null, [caotangSchema.nodes.horizontal_rule!.create()]))).toBe('***\n');
    expect(
      serialize(
        caotangSchema.nodes.doc!.create(null, [
          caotangSchema.nodes.code_block!.create({ language: null }, caotangSchema.text('plain')),
        ]),
      ),
    ).toBe('```\nplain\n```\n');
  });
});

describe('§3.3 · the handler table registers every exact-class mdast type', () => {
  it('EXACT_CLASS_MDAST_TYPES is §3.3\'s exact-class set, read out of the spec', () => {
    const spec = readFileSync(resolve(__dirname, '../../../docs/architecture/editor-engine.md'), 'utf8');
    const section = spec.slice(spec.indexOf('### 3.3 mdast handler table'), spec.indexOf('## 4. `EditorApi`'));
    expect(section.length).toBeGreaterThan(0);
    const fromSpec = new Set<string>();
    for (const line of section.split('\n')) {
      if (!line.startsWith('|') || /^\|[\s|:-]+\|$/.test(line.trim())) continue;
      const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
      const typeCell = cells[0] ?? '';
      const classCell = (cells[2] ?? '').replace(/\*\*/g, '');
      if (!/^exact/.test(classCell)) continue;
      for (const m of typeCell.matchAll(/`([a-zA-Z]+)`/g)) fromSpec.add(m[1] as string);
    }
    expect([...fromSpec].sort()).toEqual([...EXACT_CLASS_MDAST_TYPES].sort());
  });

  it('every exact-class mdast type has a parse handler — except `text`', () => {
    const parse_ = createParseHandlers(caotangSchema, []) as unknown as Record<string, unknown>;
    // `text` has no handler on purpose: the library's default (`schema.text(value)`) is the whole
    // contract. Asserted as exactly this exception; the degrade rows are `degrade.test.ts`'s subject.
    const without = EXACT_CLASS_MDAST_TYPES.filter((t) => parse_[t] === undefined);
    expect([...without]).toEqual(['text']);
    for (const type of EXACT_CLASS_MDAST_TYPES) {
      if (type === 'text') continue;
      expect(parse_[type], `parse handler for ${type}`).toBeTypeOf('function');
    }
  });

  it('every node and mark the exact class produces has a serialize handler', async () => {
    // Keyed on §3.1/§3.2 names and derived from the parsed subset, so a node without a serialize
    // handler fails here rather than at the first save.
    const serialize_ = createSerializeHandlers() as Record<string, unknown>;
    const produced = new Set<string>();
    for (const { body } of EXACT) {
      const pm = await parse(body);
      produced.add(pm.type.name);
      pm.descendants((node) => {
        produced.add(node.type.name);
        for (const mark of node.marks) produced.add(mark.type.name);
      });
    }
    const missing = [...produced].filter((name) => serialize_[name] === undefined);
    // `text` (the library reads `node.text`) and `doc` (the root `fromProseMirror` returns) need none.
    expect(missing.sort()).toEqual(['doc', 'text']);
  });

  it('the two `value`-carrying leaves keep their content in both directions', async () => {
    // remark-stringify reads `node.value`, which a `fromPmMark('inlineCode')` table does not emit.
    expect(await roundTrip('`x`\n')).toBe('`x`\n');
    expect(await roundTrip('```\nconst a = 1;\n```\n')).toBe('```\nconst a = 1;\n```\n');
  });
});

describe('§4 · the total-parse claim, and the one body that breaks it', () => {
  it('every non-empty body loads — a load never throws', async () => {
    for (const { name, body } of [...EXACT, ...RESPELLED]) {
      await expect(parse(body), name).resolves.toBeTruthy();
    }
  });

  it('an empty body projection loads as one empty paragraph — the gap is CLOSED', async () => {
    // `doc: block+` needs a block and remark-parse produces none for `''`. The fix sits in `parse`, not
    // `setContent`, so no caller has to pre-normalise: one empty paragraph is the only faithful
    // document, and `serialize(parse('')) === ''` shows no text was invented.
    for (const empty of ['', '\n', '   \n']) {
      const doc = await parse(empty);
      expect(doc.childCount, JSON.stringify(empty)).toBe(1);
      expect(serialize(doc), JSON.stringify(empty)).toBe('');
    }
  });
});

describe('a body that is only link definitions loads, and reports them (§5: parse is total)', () => {
  // The schema has no node for a definition, so such a body compiled to an empty `doc`, which the
  // library refuses; it loads as the empty document instead.
  it('loads as the empty document, keeps the definitions in its provenance, saves them byte for byte and does not throw', async () => {
    const body = '[a]: https://example.test/\n[b]: https://example.test/b "Title"\n';
    const result = await parseWithDiagnostics(body);
    expect(result.doc.childCount).toBe(1);
    expect(result.doc.textContent).toBe('');
    expect(serialize(result.doc)).toBe(body);
    // Nothing is lost, so nothing is warned: the definitions are kept (source-provenance.ts).
    expect(result.warnings).toEqual([]);
  });

  it('a definition next to text does not stop the text from loading, and is kept where it stood', async () => {
    const body = '[a]: https://example.test/\n\nHello.\n';
    const result = await parseWithDiagnostics(body);
    expect(result.doc.textContent).toBe('Hello.');
    expect(serialize(result.doc)).toBe(body);
  });

  it('the primitive path reads a definition as nothing rather than throwing', async () => {
    expect(() => insertionOf('[a]: https://example.test/', caotangSchema)).not.toThrow();
    expect(insertionOf('[a]: https://example.test/', caotangSchema).content.size).toBe(0);
  });
});

describe('insertionOf edge whitespace', () => {
  const textOf = (text: string): string => {
    const { content } = insertionOf(text, caotangSchema);
    return content.textBetween(0, content.size, '\n');
  };

  it('keeps leading and trailing spaces and tabs as the text\'s own', () => {
    expect(textOf('Ours ')).toBe('Ours ');
    expect(textOf(' \tOurs\t ')).toBe(' \tOurs\t ');
    expect(textOf('é ')).toBe('é ');
  });

  it('reads a whitespace-only text as plain text, unchanged', () => {
    expect(textOf(' \t \t')).toBe(' \t \t');
  });

  it('does not treat a line ending as edge whitespace', () => {
    expect(textOf('Ours\r\n')).not.toContain('\r');
  });

  // Measured before this change: the trailing-whitespace regex took 8.9s on 1e5 tabs followed by `x`.
  it('stays linear on a long run of tabs that does not end the text', () => {
    const text = '\t'.repeat(50_000) + 'x';
    const started = performance.now();
    const slice = insertionOf(text, caotangSchema);
    expect(performance.now() - started).toBeLessThan(500);
    expect(slice.content.textBetween(0, slice.content.size)).toBe(text);
  });
});
