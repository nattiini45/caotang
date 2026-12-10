/**
 * §3.3's degrade class: the load-fatal constructs and the `LossWarning[]` they emit. remark-prosemirror
 * 0.1.5 has no degrade path (`unknown markdown node: <type>`, and its `html` default fails the doc's
 * `block+` check), so without these handlers a manuscript with a table does not open. Footnotes left
 * the class with #270 (§3.4).
 *
 * Fixtures come from the audit's §13 corpus by name. Each construct asserts its own code and
 * `mdastType`; each has a "remove the handler and it throws" control with the library's exact
 * message; the determinism test interleaves an unrelated load; and the separation test asserts the
 * audit still throws.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { remarkProseMirror } from '@handlewithcare/remark-prosemirror';
import type { Node as PmNode } from '@tiptap/pm/model';
import type { Root as MdastRoot } from 'mdast';
import { describe, expect, it } from 'vitest';
import { CORPUS, createParseHandlers as createAuditParseHandlers, caotangSchema as auditSchema } from '@caotang/editor-audit';

import {
  DEGRADE_MDAST_TYPES,
  EXACT_CLASS_MDAST_TYPES,
  createParseHandlers,
  parse,
  parseWithDiagnostics,
  caotangSchema,
  serialize,
} from '../src/index.js';
import type { LossWarning } from '../src/index.js';

/** §13's own entry, by name. A rename fails here rather than testing nothing. */
const corpusInput = (name: string): string => {
  const entry = CORPUS.find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`no §13 corpus entry named ${name}`);
  return entry.input;
};

/** The document as data, so an assertion cannot pass on the wrong shape. */
const shapeOf = (node: PmNode): unknown =>
  [
    node.type.name,
    node.attrs,
    node.marks.map((m) => [m.type.name, m.attrs]).sort(),
    node.text,
    node.children.map(shapeOf),
  ].filter((part) => part !== null && part !== undefined);

/** A load through a hand-picked handler table, so a control can remove one key. */
const loadWith = async (handlers: Record<string, unknown>, body: string): Promise<PmNode> => {
  const load = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkProseMirror, { schema: caotangSchema, handlers: handlers as never });
  const tree = (await load.run(load.parse(body))) as MdastRoot;
  return load.stringify(tree) as unknown as PmNode;
};

/** The same load keeping the warnings, for a control on a handler whose construct the library already expands. */
const diagnoseWith = async (
  drop: string | null,
  body: string,
): Promise<{ doc: PmNode; warnings: LossWarning[] }> => {
  const warnings: LossWarning[] = [];
  const table = createParseHandlers(caotangSchema, warnings) as unknown as Record<string, unknown>;
  if (drop !== null) delete table[drop];
  return { doc: await loadWith(table, body), warnings };
};

const without = (drop: string): Record<string, unknown> => {
  const table = createParseHandlers(caotangSchema, []) as unknown as Record<string, unknown>;
  const copy = { ...table };
  delete copy[drop];
  return copy;
};

/** One parse handler, to be called directly with a hand-built state. */
type DirectHandler<T> = (node: unknown, parent: unknown, state: unknown) => T;
const handlerOf = <T>(name: string, sink: LossWarning[]): DirectHandler<T> =>
  (createParseHandlers(caotangSchema, sink) as unknown as Record<string, DirectHandler<T>>)[name]!;

/** Exact-class types added after the audit's preflight, which the audit does not register (#270). */
const AFTER_PREFLIGHT: ReadonlySet<string> = new Set(['footnoteReference', 'footnoteDefinition']);

const TABLE = corpusInput('table-gfm');
const FOOTNOTE = corpusInput('footnote-reference');
const IMAGE_REF = corpusInput('image-reference');
const LINK_REF = corpusInput('link-reference');
const TASK_ITEM = corpusInput('list-task-item');
const HTML_BLOCK = corpusInput('html-raw-block');
const HTML_INLINE = corpusInput('html-raw-inline');

describe('§3.3 degrade class — a GFM table', () => {
  it('parses, warns `lossy-structure`, and becomes one paragraph per row', async () => {
    const { doc, warnings } = await parseWithDiagnostics(TABLE);
    // §3.3: "each row serialized as one paragraph line; warning lossy-structure".
    // The header row is a row, so `| a | b |` is the first paragraph.
    expect(warnings).toEqual([
      {
        code: 'lossy-structure',
        mdastType: 'table',
        position: { line: 1, column: 1 },
        detail: expect.stringContaining('one paragraph per row'),
      },
    ]);
    expect(shapeOf(doc)).toEqual([
      'doc',
      {},
      [],
      [
        ['paragraph', {}, [], [['text', {}, [], 'a b', []]]],
        ['paragraph', {}, [], [['text', {}, [], '1 2', []]]],
      ],
    ]);
  });

  it('the join is a space, and a row of dashes stays a paragraph — the two facts that hold the choice', async () => {
    // A `|` join would leave the delimiter in the saved text (`a | b`); a paragraph per row never
    // re-forms a table either way, so the bytes are what hold the choice.
    const src = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n';
    const out = serialize(await parse(src));
    expect(out).toBe('a b\n\n1 2\n\n3 4\n');
    expect(out).not.toContain('|');

    // The space join's sharp edge: an all-dash row saves as `--- ---`, a thematic break unless the
    // canonical escaping carries it.
    const tricky = serialize(await parse('| a | b |\n| --- | --- |\n| --- | --- |\n'));
    const load = unified().use(remarkParse).use(remarkGfm);
    const blocks = ((load.parse(tricky) as MdastRoot).children ?? []).map((c) => c.type);
    expect(blocks).toEqual(['paragraph', 'paragraph']);
    // And §3.3's invariant is a fixed point, not a shape.
    expect(serialize(await parse(tricky))).toBe(tricky);
  });
});

describe('§3.4 footnotes — no longer a degrade (#270)', () => {
  it('parses without a warning, into a marker and a note, and saves byte for byte', async () => {
    const { doc, warnings, dialect } = await parseWithDiagnostics(FOOTNOTE);
    expect(warnings).toEqual([]);
    expect(dialect).toEqual([]);
    expect(shapeOf(doc)).toEqual([
      'doc',
      {},
      [],
      [
        ['paragraph', {}, [], [['text', {}, [], 'Text', []], ['footnote_reference', { label: '1' }, [], []]]],
        ['footnote_definition', { label: '1' }, [], [['paragraph', {}, [], [['text', {}, [], 'The note.', []]]]]],
      ],
    ]);
    expect(serialize(doc)).toBe(`${FOOTNOTE}\n`);
  });

  it('CONTROL: without the definition handler the note is dropped, and the marker cannot be written as a footnote', async () => {
    // The library's default drops a definition silently, and a marker with no note re-parses as text.
    const doc = await loadWith(without('footnoteDefinition'), FOOTNOTE);
    expect(serialize(doc)).toBe('Text[^1]\n');
    expect(serialize(await parse(serialize(doc)))).toBe('Text\\[^1]\n');
  });
});

describe('§3.3 degrade class — an image reference', () => {
  it('parses without a warning, shows a direct image, and saves the reference as it was written', async () => {
    const { doc, warnings } = await parseWithDiagnostics(IMAGE_REF);
    // The reference and its definition are kept in the source provenance, so nothing is warned.
    expect(warnings).toEqual([]);
    // §3.3: the image shows with the resolved URL, and carries the id of its written source.
    expect(shapeOf(doc)).toEqual([
      'doc',
      { provenance: expect.anything() },
      [],
      [['paragraph', {}, [], [['image', { src: 'img.png', alt: 'alt', title: null, prov: 'r1' }, [], []]]]],
    ]);
    expect(serialize(doc)).toBe(IMAGE_REF.replace(/\n*$/, '\n'));
  });

  it('a reference whose spelling cannot be kept expands to a direct image and warns', async () => {
    // A label with a line break cannot be sliced back out as one line.
    const { warnings } = await parseWithDiagnostics('![al\nt][d]\n\n[d]: img.png\n');
    expect(warnings.map((w) => [w.code, w.mdastType])).toEqual([['lossy-attribute', 'imageReference']]);
  });

  it('an undefined reference never reaches a handler at all — measured, not assumed', async () => {
    // remark-parse resolves references itself, so `![alt][nowhere]` arrives as text and the
    // fallback below cannot be reached through the parse chain.
    const { doc, warnings } = await parseWithDiagnostics('![alt][nowhere]\n');
    expect(warnings).toEqual([]);
    expect(shapeOf(doc)).toEqual(['doc', {}, [], [['paragraph', {}, [], [['text', {}, [], '![alt][nowhere]', []]]]]]);
  });

  it('the unresolvable-reference fallback degrades to literal text, called directly', async () => {
    // The branch itself, called at the handler: a state this library version never produces still
    // degrades to literal text and a warning, not a throw.
    const sink: LossWarning[] = [];
    const handler = handlerOf<PmNode[]>('imageReference', sink);
    const built = handler(
      { type: 'imageReference', identifier: 'nowhere', alt: 'alt', referenceType: 'shortcut' },
      { type: 'paragraph' },
      { definitionById: new Map(), one: () => null, all: () => [] },
    );
    expect(built.map((node) => node.text)).toEqual(['![alt]']);
    expect(sink.map((w) => [w.code, w.mdastType])).toEqual([['lossy-attribute', 'imageReference']]);
    expect(sink[0]!.detail).toContain('could not be resolved');
  });
});

describe('§3.3 degrade class — a GFM task item', () => {
  it('warns `lossy-attribute` per item and keeps the item as a plain list item', async () => {
    const { doc, warnings } = await parseWithDiagnostics(TASK_ITEM);
    // Two items, one ticked: two warnings at their own positions.
    expect(warnings.map((w) => [w.code, w.mdastType, w.position])).toEqual([
      ['lossy-attribute', 'listItem', { line: 1, column: 1 }],
      ['lossy-attribute', 'listItem', { line: 2, column: 1 }],
    ]);
    // The content is exact, with no attrs invented for the checkbox.
    expect(shapeOf(doc)).toEqual([
      'doc',
      {},
      [],
      [[
        'bullet_list',
        {},
        [],
        [
          ['list_item', {}, [], [['paragraph', {}, [], [['text', {}, [], 'undone', []]]]]],
          ['list_item', {}, [], [['paragraph', {}, [], [['text', {}, [], 'done', []]]]]],
        ],
      ]],
    ]);
    // `[ ]` and `[x]` both go, and neither leaves a trace.
    expect(serialize(doc)).toBe('- undone\n- done\n');
  });

  it('CONTROL: a plain list item of the same shape is not a degrade', async () => {
    // `listItem` is exact-content, so a plain list item must not warn.
    const { warnings } = await parseWithDiagnostics('- undone\n- done\n');
    expect(warnings).toEqual([]);
  });

  it('CONTROL: the degraded bytes predate the warning, because the schema has nowhere to put a checkbox', async () => {
    // The bytes were lossy before any warning existed: §3.1's `list_item` has no `checked`, so a
    // hand-built document saves to exactly what the fixture degrades to. (0.1.5 has no `listItem`
    // default to remove the handler against.)
    const hand = caotangSchema.nodes.doc!.create(null, [
      caotangSchema.nodes.bullet_list!.create(null, [
        caotangSchema.nodes.list_item!.create(null, [
          caotangSchema.nodes.paragraph!.create(null, caotangSchema.text('undone')),
        ]),
        caotangSchema.nodes.list_item!.create(null, [
          caotangSchema.nodes.paragraph!.create(null, caotangSchema.text('done')),
        ]),
      ]),
    ]);
    expect(serialize(hand)).toBe('- undone\n- done\n');
    expect(serialize(await parse(TASK_ITEM))).toBe(serialize(hand));
  });

  it('CONTROL: the handler itself is silent for a `checked` of null', async () => {
    // `checked: null` is what every plain list item carries, so it must stay silent.
    const sink: LossWarning[] = [];
    const handler = handlerOf<PmNode>('listItem', sink);
    handler(
      { type: 'listItem', checked: null, children: [] },
      { type: 'bullet_list' },
      { all: () => [], one: () => null, definitionById: new Map() },
    );
    expect(sink).toEqual([]);
  });

  it('a nested task item warns at its own position, not the list\'s', async () => {
    // A handler reporting the parent's position would look right in the two-item fixture.
    const { warnings } = await parseWithDiagnostics('- parent\n  - [x] child\n');
    expect(warnings.map((w) => [w.code, w.mdastType, w.position])).toEqual([
      ['lossy-attribute', 'listItem', { line: 2, column: 3 }],
    ]);
  });
});

describe('§3.3 degrade class — a fence info string', () => {
  it('warns `lossy-attribute` when the fence carries more than its language', async () => {
    // `js title=x` is `lang: 'js', meta: 'title=x'`; §3.1's `code_block` has no slot for the meta.
    const { doc, warnings } = await parseWithDiagnostics('```js title=x\nconst a = 1;\n```\n');
    expect(warnings.map((w) => [w.code, w.mdastType, w.position])).toEqual([
      ['lossy-attribute', 'code', { line: 1, column: 1 }],
    ]);
    // The language is kept and the meta is not.
    expect(serialize(doc)).toBe('```js\nconst a = 1;\n```\n');
  });

  it('CONTROL: a fence with only a language warns nothing', async () => {
    // A fence with only a language is exact-content.
    const { warnings } = await parseWithDiagnostics('```js\nconst a = 1;\n```\n');
    expect(warnings).toEqual([]);
  });
});

describe('§3.3 degrade class — a link reference', () => {
  it('parses without a warning, shows a direct link, and saves the reference and its definition as written', async () => {
    const { doc, warnings } = await parseWithDiagnostics(LINK_REF);
    // Kept in the source provenance, so nothing is lost and nothing is warned.
    expect(warnings).toEqual([]);
    expect(shapeOf(doc)).toEqual([
      'doc',
      { provenance: expect.anything() },
      [],
      [
        [
          'paragraph',
          {},
          [],
          [
            ['text', {}, [['link', { href: 'https://example.com', title: null, prov: 'r1' }]], 'text', []],
          ],
        ],
      ],
    ]);
    expect(serialize(doc)).toBe('[text][ref]\n\n[ref]: https://example.com\n');
  });
  it('CONTROL: without the handler the reference still resolves, and silently', async () => {
    // The library's default expands a link reference correctly, so the handler's deliverable is the
    // warning: the same bytes, one warning fewer.
    const withoutHandler = await diagnoseWith('linkReference', LINK_REF);
    expect(serialize(withoutHandler.doc)).toBe('[text](https://example.com)\n');
    // Only the definition — which the handler owns — is left.
    expect(withoutHandler.warnings.map((w) => [w.code, w.mdastType])).toEqual([
      ['lossy-attribute', 'definition'],
    ]);
    // The handler without a provenance capture (the primitive path, `insertionOf`) still expands and still warns twice.
    const withHandler = await diagnoseWith(null, LINK_REF);
    expect(serialize(withHandler.doc)).toBe(serialize(withoutHandler.doc));
    expect(withHandler.warnings).toHaveLength(2);
  });

  it('a reference with a title carries the title through', async () => {
    // The definition's title is the one part of it that survives into the direct link.
    const { doc } = await parseWithDiagnostics('[text][ref]\n\n[ref]: https://e.com "T"\n');
    const marks: Array<Record<string, unknown>> = [];
    doc.descendants((node) => {
      for (const mark of node.marks) marks.push(mark.attrs);
    });
    expect(marks).toEqual([{ href: 'https://e.com', title: 'T', prov: 'r1' }]);
    expect(serialize(doc)).toBe('[text][ref]\n\n[ref]: https://e.com "T"\n');
  });

  it('two references to one definition share it: both are kept, and neither warns', async () => {
    const body = 'see [a][d] and [b][d]\n\n[d]: https://e.com\n';
    const { doc, warnings } = await parseWithDiagnostics(body);
    expect(warnings).toEqual([]);
    expect(serialize(doc)).toBe(body);
  });

  it('a reference whose label carries a mark expands and warns, and keeps its definition', async () => {
    // A mark cannot be written back inside a reference's brackets, so this reference degrades; the definition is kept.
    const { warnings } = await parseWithDiagnostics('see [*em*][d]\n\n[d]: https://e.com\n');
    expect(warnings.map((w) => [w.code, w.mdastType])).toEqual([['lossy-attribute', 'linkReference']]);
  });

  it('marks the label, not the paragraph — and puts the link mark last', async () => {
    // Observable in the bytes: the `em` mark wraps the link mark.
    const { doc } = await parseWithDiagnostics('see [*em*][d]\n\n[d]: https://e.com\n');
    expect(serialize(doc)).toBe('see _[em](https://e.com)_\n\n[d]: https://e.com\n');
    const marks: string[] = [];
    doc.descendants((node) => {
      marks.push(...node.marks.map((m) => m.type.name));
    });
    expect(marks).toEqual(['em', 'link']);
  });

  it('an undefined reference never reaches the handler — measured, not assumed', async () => {
    // Re-measured for this construct: `[text][nowhere]` arrives as literal text.
    const { doc, warnings } = await parseWithDiagnostics('see [text][nowhere]\n');
    expect(warnings).toEqual([]);
    expect(doc.textBetween(0, doc.content.size)).toBe('see [text][nowhere]');
  });

  it('the unresolvable-reference fallback degrades to the link spelling, called directly', async () => {
    // Called at the handler: the parse chain cannot reach it. The spelling matters, since a footnote
    // shape (`[^text][ref]`) would re-parse as a different construct.
    const sink: LossWarning[] = [];
    const handler = handlerOf<PmNode[]>('linkReference', sink);
    const state = { definitionById: new Map(), one: () => null, all: () => [] };
    for (const [referenceType, expected] of [
      ['shortcut', '[docs]'],
      ['collapsed', '[docs][]'],
      ['full', '[docs][label]'],
    ] as const) {
      sink.length = 0;
      const built = handler(
        { type: 'linkReference', identifier: 'docs', label: 'label', referenceType },
        { type: 'paragraph' },
        state,
      );
      expect(built.map((node) => node.text), referenceType).toEqual([expected]);
      expect(sink.map((w) => [w.code, w.mdastType]), referenceType).toEqual([
        ['lossy-attribute', 'linkReference'],
      ]);
      expect(sink[0]!.detail, referenceType).toContain('could not be resolved');
    }
  });
});

describe('§5 canonical dialect — the one option the pipeline does not pin', () => {
  it('a list directly after a list alternates its marker, and the round trip needs it', async () => {
    // A list directly after a list is written with the other marker, and that is what keeps the two
    // lists two: `- a\n\n- b` re-parses as one loose list. §5's single spelling is per position.
    const { doc } = await parseWithDiagnostics('* a\n- b\n');
    expect(serialize(doc)).toBe('- a\n\n* b\n');

    const reparsesAsTwoLists = async (markdown: string): Promise<number> => {
      const tree = await unified().use(remarkParse).use(remarkGfm).run(
        unified().use(remarkParse).use(remarkGfm).parse(markdown),
      );
      return ((tree as MdastRoot).children ?? []).filter((node) => node.type === 'list').length;
    };
    // Non-vacuity: the alternation still separates the two spellings.
    expect(await reparsesAsTwoLists('- a\n\n* b\n')).toBe(2);
    expect(await reparsesAsTwoLists('- a\n\n- b\n')).toBe(1);
  });

  it('an ordered list alternates its delimiter the same way', async () => {
    // The ordered variant alternates its delimiter: `1. a\n\n1) b`.
    const { doc } = await parseWithDiagnostics('1. one\n\n1) two\n');
    expect(serialize(doc)).toBe('1. one\n\n1) two\n');
  });

  it('a single list, and a list that follows a paragraph, keep the pinned marker', async () => {
    // The trigger is a preceding sibling list, not being a list.
    expect(serialize(await parse('- a\n'))).toBe('- a\n');
    expect(serialize(await parse('para\n\n- a\n'))).toBe('para\n\n- a\n');
    expect(serialize(await parse('> - a\n'))).toBe('> - a\n');
  });
});

describe('§3.3 degrade class — a raw HTML block', () => {
  it('parses, warns `unsupported-node`, and becomes a paragraph of literal text', async () => {
    const { doc, warnings } = await parseWithDiagnostics(HTML_BLOCK);
    // §3.3: a literal text paragraph, the whole value kept, tags included (the library default keeps only the inner text).
    expect(warnings).toEqual([
      {
        code: 'unsupported-node',
        mdastType: 'html',
        position: { line: 1, column: 1 },
        detail: expect.stringContaining('literal text'),
      },
    ]);
    expect(shapeOf(doc)).toEqual([
      'doc',
      {},
      [],
      [['paragraph', {}, [], [['text', {}, [], '<div>raw</div>', []]]]],
    ]);
    expect(serialize(doc)).toBe('\\<div>raw\\</div>\n');
  });

  it('the inline case keeps BOTH tags, which the library default drops', async () => {
    // With the library's own handler the closing tag is gone; this one keeps the whole raw value.
    const { doc, warnings } = await parseWithDiagnostics(HTML_INLINE);
    expect(doc.textBetween(0, doc.content.size, '\n')).toBe('text with <span>html</span> inside');
    expect(serialize(doc)).toBe('text with \\<span>html\\</span> inside\n');
    // One warning per mdast node: `<span>` and `</span>` are two `html` nodes.
    expect(warnings.map((w) => [w.code, w.mdastType, w.position])).toEqual([
      ['unsupported-node', 'html', { line: 1, column: 11 }],
      ['unsupported-node', 'html', { line: 1, column: 21 }],
    ]);
  });
});

describe('§3.3 degrade class — the invariant is stability, not byte-identity', () => {
  /** All four classes, one per block, written out: joined fixtures would let the HTML block swallow the next line. */
  const ALL = [
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    'Text[^1]',
    '',
    '[^1]: The note.',
    '',
    '![alt][ref]',
    '',
    '[ref]: img.png',
    '',
    '<div>raw</div>',
    '',
    'text with <span>html</span> inside',
    '',
  ].join('\n');

  it('a no-op edit cycle never dirties the bytes (§3.3\'s own words)', async () => {
    for (const [name, body] of [
      ['table-gfm', TABLE],
      ['footnote-reference', FOOTNOTE],
      ['image-reference', IMAGE_REF],
      ['link-reference', LINK_REF],
      ['list-task-item', TASK_ITEM],
      ['html-raw-block', HTML_BLOCK],
      ['html-raw-inline', HTML_INLINE],
      ['all four classes', ALL],
    ] as const) {
      const once = serialize(await parse(body));
      const twice = serialize(await parse(once));
      expect(twice, `second cycle for ${name}`).toBe(once);
    }
  });

  it('two loads of one body yield the same warnings in the same order', async () => {
    const first = await parseWithDiagnostics(ALL);
    const second = await parseWithDiagnostics(ALL);
    expect(second.warnings).toEqual(first.warnings);
    // The dialect channel is derived per load too.
    expect(second.dialect).toEqual(first.dialect);
    expect(shapeOf(second.doc)).toEqual(shapeOf(first.doc));
    // Document order, with every position; the kept reference and the footnote warn nothing.
    expect(first.warnings.map((w) => [w.code, w.mdastType, w.position])).toEqual([
      ['lossy-structure', 'table', { line: 1, column: 1 }],
      ['unsupported-node', 'html', { line: 13, column: 1 }],
      ['unsupported-node', 'html', { line: 15, column: 11 }],
      ['unsupported-node', 'html', { line: 15, column: 21 }],
    ]);
  });

  it('an unrelated load in between does not change a body\'s warnings', async () => {
    // A module-level collector passes every single-parse assertion and fails here.
    const before = await parseWithDiagnostics(TASK_ITEM);
    await parseWithDiagnostics(TABLE);
    await parseWithDiagnostics(ALL);
    const after = await parseWithDiagnostics(TASK_ITEM);
    expect(after.warnings).toEqual(before.warnings);
    expect(after.warnings).toHaveLength(2);
  });

  it('a body with nothing to degrade returns an empty list, not a missing one', async () => {
    // An empty array, not `undefined`: the banner must tell "nothing degraded" from "never reported".
    const { warnings } = await parseWithDiagnostics('plain paragraph\n');
    expect(warnings).toEqual([]);
  });

  it('`parse` is the same document as `parseWithDiagnostics(...).doc`', async () => {
    // One is a projection of the other, held on every fixture.
    for (const body of [TABLE, FOOTNOTE, IMAGE_REF, LINK_REF, TASK_ITEM, HTML_BLOCK, HTML_INLINE]) {
      expect(shapeOf(await parse(body))).toEqual(shapeOf((await parseWithDiagnostics(body)).doc));
    }
  });
});

describe('§3.3 controls — without its handler, each load-fatal construct fails to load', () => {
  // `html` has a library default, which fails the doc's content check rather than throwing by name.
  it.each([
    ['table', TABLE, 'unknown markdown node: table'],
    ['footnoteReference', FOOTNOTE, 'unknown markdown node: footnoteReference'],
    ['imageReference', IMAGE_REF, 'unknown markdown node: imageReference'],
    ['html', HTML_BLOCK, 'Invalid content for node doc'],
  ])('CONTROL: without the %s handler the fixture throws the library message', async (type, body, message) => {
    await expect(loadWith(without(type), body)).rejects.toThrow(message);
  });
});

describe('the degrade table is §3.3\'s, and a subset of it', () => {
  const specDegradeTypes = (): string[] => {
    const spec = readFileSync(resolve(__dirname, '../../../docs/architecture/editor-engine.md'), 'utf8');
    const section = spec.slice(
      spec.indexOf('### 3.3 mdast handler table'),
      spec.indexOf('## 4. `EditorApi`'),
    );
    expect(section.length).toBeGreaterThan(0);
    const found = new Set<string>();
    for (const line of section.split('\n')) {
      if (!line.startsWith('|') || /^\|[\s|:-]+\|$/.test(line.trim())) continue;
      const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
      const classCell = (cells[2] ?? '').replace(/\*\*/g, '');
      if (!/^degrade$/.test(classCell)) continue;
      for (const m of (cells[0] ?? '').matchAll(/`([a-zA-Z]+)`/g)) found.add(m[1] as string);
    }
    return [...found].sort();
  };

  it('registers nothing §3.3 does not classify as degrade', () => {
    // A handler for a type §3.3 does not call a degrade would be a second spec.
    const fromSpec = specDegradeTypes();
    expect(fromSpec.length).toBeGreaterThan(0);
    const invented = [...DEGRADE_MDAST_TYPES].filter((t) => !fromSpec.includes(t)).sort();
    expect(invented).toEqual([]);
  });

  it('registers the three load-fatal degrade constructs, and the fourth as exact (#270)', () => {
    for (const type of ['table', 'imageReference', 'html']) {
      expect([...DEGRADE_MDAST_TYPES], `degrade handler for ${type}`).toContain(type);
    }
    // `footnoteReference` is load-fatal without a handler too; since §3.4 its handler is exact.
    expect([...DEGRADE_MDAST_TYPES]).not.toContain('footnoteReference');
    expect([...EXACT_CLASS_MDAST_TYPES]).toContain('footnoteReference');
  });

  it('registers each of them as a function, and nothing else', () => {
    const table = createParseHandlers(caotangSchema, []) as unknown as Record<string, unknown>;
    for (const type of DEGRADE_MDAST_TYPES) {
      expect(table[type], `degrade handler for ${type}`).toBeTypeOf('function');
    }
    // Every key not listed is the exact class minus `text` (pinned against the spec in `pipeline.test.ts`).
    const listed = new Set<string>(DEGRADE_MDAST_TYPES);
    const notListed = Object.keys(table).filter((key) => !listed.has(key));
    expect(notListed.sort()).toEqual(
      EXACT_CLASS_MDAST_TYPES.filter((type) => type !== 'text').sort(),
    );
  });

  it('`linkReference` is registered now, and the reason it was absent is written down', () => {
    // 0.1.5's default already expands a link reference, so nothing forced this handler: §3.3's
    // warning is the deliverable.
    expect([...DEGRADE_MDAST_TYPES]).toContain('linkReference');
    expect(specDegradeTypes()).toContain('linkReference');
    const table = createParseHandlers(caotangSchema, []) as unknown as Record<string, unknown>;
    expect(table.linkReference).toBeTypeOf('function');
  });
});

describe('the product and the audit keep separate handler tables', () => {
  it('the audit registers none of the product\'s degrade handlers', async () => {
    const audit = createAuditParseHandlers(auditSchema) as unknown as Record<string, unknown>;
    // Non-vacuity: an audit that registered nothing would pass "registers none of the degrade handlers".
    const registered = Object.keys(audit);
    expect(registered.length).toBeGreaterThan(0);
    for (const type of EXACT_CLASS_MDAST_TYPES) {
      if (type === 'text') continue;
      // Footnotes joined the exact class after the audit's preflight (#270); it still measures the library throwing.
      if (AFTER_PREFLIGHT.has(type)) {
        expect(audit[type], `audit handler for ${type}`).toBeUndefined();
        continue;
      }
      expect(audit[type], `audit exact-class handler for ${type}`).toBeTypeOf('function');
    }
    const shared = DEGRADE_MDAST_TYPES.filter((type) => audit[type] !== undefined);
    expect(shared).toEqual([]);
  });

  it('CONTROL: the audit still throws on all four — the separation is load-bearing', async () => {
    // The audit is still the instrument it was built as: each message is 0.1.5's.
    const { parse: auditParse } = await import('@caotang/editor-audit');
    await expect(auditParse(TABLE)).rejects.toThrow('unknown markdown node: table');
    await expect(auditParse(FOOTNOTE)).rejects.toThrow('unknown markdown node: footnoteReference');
    await expect(auditParse(IMAGE_REF)).rejects.toThrow('unknown markdown node: imageReference');
    await expect(auditParse(HTML_BLOCK)).rejects.toThrow('Invalid content for node doc');
  });

  it('CONTROL: the same document degrades under the product and fails under the audit', async () => {
    // The two halves above, on one input.
    const { parse: auditParse } = await import('@caotang/editor-audit');
    const mine = await parse(TABLE);
    expect(shapeOf(mine)).toEqual([
      'doc',
      {},
      [],
      [
        ['paragraph', {}, [], [['text', {}, [], 'a b', []]]],
        ['paragraph', {}, [], [['text', {}, [], '1 2', []]]],
      ],
    ]);
    await expect(auditParse(TABLE)).rejects.toThrow();
  });
});

describe('the product\'s warnings are its own, not the audit\'s measurements', () => {
  it('every warning names a construct this product registered a handler for', async () => {
    const { warnings } = await parseWithDiagnostics(
      [TABLE, FOOTNOTE, IMAGE_REF, HTML_BLOCK, HTML_INLINE, LINK_REF, TASK_ITEM].join('\n'),
    );
    // Checked against the handler table, not `DEGRADE_MDAST_TYPES`: a task item's warning names an
    // exact-class type that still loses an attribute.
    const table = createParseHandlers(caotangSchema, []) as unknown as Record<string, unknown>;
    expect(Object.keys(table).length).toBeGreaterThan(0);
    for (const warning of warnings satisfies LossWarning[]) {
      expect(table[warning.mdastType], `handler for ${warning.mdastType}`).toBeTypeOf('function');
      expect(['unsupported-node', 'lossy-attribute', 'lossy-structure']).toContain(warning.code);
      expect(warning.detail.length).toBeGreaterThan(0);
    }
  });
});
