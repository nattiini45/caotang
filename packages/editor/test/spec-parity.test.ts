/**
 * §3.1 and §3.2, read out of the spec and compared to `caotangSchema` column by column: names, groups,
 * content expressions, attrs and their requiredness. A hand-copied table would only prove the copy
 * matches itself. The second half re-derives the two load-bearing measurements (`code_block: text`
 * is unbuildable, `inline+` is lossy) as pinned counterexamples, so a future ProseMirror that changes
 * either fails here.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Schema } from '@tiptap/pm/model';
import type { MarkSpec, NodeSpec } from '@tiptap/pm/model';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { fromProseMirror, remarkProseMirror } from '@handlewithcare/remark-prosemirror';
import type { Root as MdastRoot } from 'mdast';
import { describe, expect, it } from 'vitest';

import {
  CANONICAL_STRINGIFY_OPTIONS,
  createParseHandlers,
  createSerializeHandlers,
  caotangSchema,
} from '../src/index.js';

const specPath = resolve(__dirname, '../../../docs/architecture/editor-engine.md');

type Requiredness = 'required' | 'optional' | 'unstated';

interface SpecAttr {
  name: string;
  requiredness: Requiredness;
}

interface SpecNodeRow {
  node: string;
  group: string;
  content: string;
  attrs: SpecAttr[];
}

interface SpecMarkRow {
  mark: string;
  attrs: SpecAttr[];
}

/** `—` is how these tables say "none"; an em dash is not a value. */
const cell = (raw: string): string => {
  const stripped = raw.replace(/`/g, '').replace(/\*\*/g, '').trim();
  return stripped === '—' || stripped === '-' ? '' : stripped.replace(/\\\|/g, '|');
};

/** Split a table row on unescaped pipes only: §3.1's `heading` attrs cell is `level: 1\|2\|…`. */
const splitRow = (line: string): string[] =>
  line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((c) => c.trim());

/** The `|---|---|` delimiter row is a row of the table in markdown, not of the schema. */
const isDelimiter = (line: string): boolean => /^\|[\s|:-]+\|$/.test(line.trim());

/**
 * The Attrs column is a prose list: `src: string` (required), `alt?: string`. With neither `?` nor
 * `(required)` the requiredness is unstated rather than guessed.
 */
const parseAttrs = (raw: string): SpecAttr[] => {
  const value = cell(raw);
  if (value === '') return [];
  return value.split(',').map((part) => {
    const m = /^([a-z_]+)(\?)?\s*:\s*(.+)$/.exec(part.trim());
    if (!m) throw new Error(`§3 Attrs cell is not "name: type": ${JSON.stringify(part)}`);
    const name = m[1] as string;
    const declared = m[3] as string;
    const requiredness: Requiredness = m[2] === '?'
      ? 'optional'
      : /\(required\)/.test(declared)
        ? 'required'
        : 'unstated';
    return { name, requiredness };
  });
};

function section(heading: string, until: string): string {
  const spec = readFileSync(specPath, 'utf8');
  const from = spec.indexOf(heading);
  const to = spec.indexOf(until);
  expect(from, `${heading} not found in editor-engine.md`).toBeGreaterThan(-1);
  expect(to, `${until} not found in editor-engine.md`).toBeGreaterThan(from);
  return spec.slice(from, to);
}

/** The table's body rows between two headings, as cells; the header row is skipped by its first cell. */
function tableRows(heading: string, until: string, header: string): string[][] {
  const rows: string[][] = [];
  for (const line of section(heading, until).split('\n')) {
    if (!line.startsWith('|') || isDelimiter(line)) continue;
    const c = splitRow(line);
    const first = cell(c[0] ?? '');
    if (first === '' || first === header) continue;
    rows.push(c);
  }
  return rows;
}

const specNodes: SpecNodeRow[] = tableRows('### 3.1 Nodes', '### 3.2 Marks', 'Node').map((c) => ({
  node: cell(c[0] ?? ''),
  group: cell(c[1] ?? ''),
  content: cell(c[2] ?? ''),
  attrs: parseAttrs(c[3] ?? ''),
}));
const specMarks: SpecMarkRow[] = tableRows('### 3.2 Marks', '### 3.3 mdast handler table', 'Mark').map((c) => ({
  mark: cell(c[0] ?? ''),
  attrs: parseAttrs(c[1] ?? ''),
}));

/** Read off the `NodeType`: `schema.spec.nodes` is an `OrderedMap`, and a lookup by name there is `undefined`. */
const declaredContent = (name: string): string => (caotangSchema.nodes[name]!.spec.content ?? '').trim();
/** `spec.group` is the declared group; §3.1 gives at most one per node. */
const declaredGroup = (name: string): string => caotangSchema.nodes[name]!.spec.group ?? '';
/** Each declared attr, with whether it has a default. */
const attrsWithDefault = (spec: NodeSpec | MarkSpec): Array<[string, boolean]> =>
  Object.entries(spec.attrs ?? {}).map(([k, v]) => [k, Object.prototype.hasOwnProperty.call(v, 'default')]);
const declaredAttrs = (name: string): Array<[string, boolean]> => attrsWithDefault(caotangSchema.nodes[name]!.spec);

/** A ProseMirror attr with a default is optional at runtime whatever the table says, so this compares the meaning. */
const expectRequiredness = (declared: Array<[string, boolean]>, owner: string, attrs: SpecAttr[], where: string): void => {
  for (const attr of attrs) {
    if (attr.requiredness === 'unstated') continue; // the spec does not say; do not guess
    const hasDefault = declared.find(([n]) => n === attr.name)?.[1] ?? false;
    expect(hasDefault, `${owner}.${attr.name} is ${attr.requiredness} in ${where}`).toBe(
      attr.requiredness === 'optional',
    );
  }
};

/**
 * Rebuild this schema with some node specs changed. Built from each `NodeType.spec`: a cloned
 * `schema.spec` holds an `OrderedMap` and fails with a misleading "missing its top node type".
 */
const rebuild = (mutate: (nodes: Record<string, NodeSpec>) => void): Schema => {
  const nodes: Record<string, NodeSpec> = {};
  for (const name of Object.keys(caotangSchema.nodes)) {
    nodes[name] = { ...caotangSchema.nodes[name]!.spec };
  }
  const marks: Record<string, MarkSpec> = {};
  for (const name of Object.keys(caotangSchema.marks)) {
    marks[name] = { ...caotangSchema.marks[name]!.spec };
  }
  mutate(nodes);
  return new Schema({ nodes, marks, topNode: 'doc' });
};

describe('§3.1 Nodes — the schema, read column by column out of the spec', () => {
  it('§3.1 parses into 14 node rows — a broken parse must fail, not pass', () => {
    // 14 = doc, paragraph, heading, blockquote, bullet_list, ordered_list,
    // list_item, horizontal_rule, code_block, hard_break, image, the two
    // footnote nodes (#270, §3.4), text.
    expect(specNodes).toHaveLength(14);
    expect(specNodes.map((r) => r.node)).toEqual([
      'doc',
      'paragraph',
      'heading',
      'blockquote',
      'bullet_list',
      'ordered_list',
      'list_item',
      'horizontal_rule',
      'code_block',
      'hard_break',
      'image',
      'footnote_reference',
      'footnote_definition',
      'text',
    ]);
  });

  it('the two node sets are equal in both directions', () => {
    const spec = specNodes.map((r) => r.node).sort();
    const code = Object.keys(caotangSchema.nodes).sort();
    expect(code).toEqual(spec);
  });

  for (const row of specNodes) {
    it(`${row.node}: group, content expression and attrs are §3.1's`, () => {
      expect(declaredGroup(row.node), 'group').toBe(row.group);
      expect(declaredContent(row.node), 'content').toBe(row.content);
      expect(declaredAttrs(row.node).map(([n]) => n), 'attr names').toEqual(
        row.attrs.map((a) => a.name),
      );
      expectRequiredness(declaredAttrs(row.node), row.node, row.attrs, '§3.1');
    });
  }

  it('the content expressions are load-bearing, not decoration', () => {
    // Each probe is the behavioural consequence of one cell.
    const { doc, paragraph, heading, code_block: codeBlock, list_item: item, bullet_list: bullet } =
      caotangSchema.nodes;
    // `block+` on doc: one block is enough, zero is not.
    expect(doc!.createAndFill()).not.toBeNull();
    expect(() => doc!.createChecked([])).toThrow(/Invalid content/);
    // `inline*` on paragraph/heading: a paragraph with no inline is constructible.
    expect(paragraph!.createAndFill()).not.toBeNull();
    expect(heading!.createAndFill({ level: 1 })).not.toBeNull();
    // `text*` on code_block: an empty fence is constructible.
    expect(codeBlock!.createAndFill({ language: null })).not.toBeNull();
    // `block+` on list_item, `list_item+` on bullet_list.
    expect(item!.createAndFill()).not.toBeNull();
    expect(bullet!.createAndFill()).not.toBeNull();
    expect(() => bullet!.createChecked([])).toThrow(/Invalid content/);
  });
});

describe('§3.2 Marks', () => {
  it('§3.2 parses into 5 mark rows, and the two mark sets are equal', () => {
    expect(specMarks.map((r) => r.mark)).toEqual(['em', 'strong', 'strike', 'code', 'link']);
    expect(Object.keys(caotangSchema.marks).sort()).toEqual(specMarks.map((r) => r.mark).sort());
  });

  for (const row of specMarks) {
    it(`${row.mark}: attrs are §3.2's, with requiredness as the table states it`, () => {
      const declared = attrsWithDefault(caotangSchema.marks[row.mark]!.spec);
      expect(declared.map(([n]) => n)).toEqual(row.attrs.map((a) => a.name));
      expectRequiredness(declared, row.mark, row.attrs, '§3.2');
    });
  }

  it('a required attr is required at runtime, not merely documented as such', () => {
    // With a default `create({})` would succeed; without one ProseMirror refuses.
    expect(() => caotangSchema.nodes.image!.create({})).toThrow(/No value supplied for attribute src/);
    expect(() => caotangSchema.marks.link!.create({})).toThrow(/No value supplied for attribute href/);
  });
});

describe('the two load-bearing cells, re-derived so the decision cannot become an opinion', () => {
  it("§3.1's rejected `code_block: text` is not a schema ProseMirror can build", () => {
    expect(() =>
      rebuild((nodes) => {
        nodes.code_block = { ...nodes.code_block!, content: 'text' };
      }),
    ).toThrow(/Only non-generatable nodes \(text\)/);
  });

  it("§3.1's rejected `inline+` round-trips three real constructs lossily", async () => {
    // `createAndFill` fills an `inline+` slot with an empty text node, which serializes as a hard break
    // inside a block container.
    const strict = rebuild((nodes) => {
      nodes.paragraph = { ...nodes.paragraph!, content: 'inline+' };
      nodes.heading = { ...nodes.heading!, content: 'inline+' };
    });
    expect(strict.nodes.paragraph!.spec.content).toBe('inline+');

    // A local copy of §5's chain over a schema that must never ship, with the product's own handlers
    // and options, so only the content expression differs.
    const roundTrip = async (body: string): Promise<string> => {
      const load = unified()
        .use(remarkParse)
        .use(remarkGfm)
        .use(remarkProseMirror, { schema: strict, handlers: createParseHandlers(strict, []) as never });
      const tree = (await load.run(load.parse(body))) as MdastRoot;
      const pm = load.stringify(tree) as unknown as Parameters<typeof fromProseMirror>[0];
      const handlers = createSerializeHandlers();
      const md = fromProseMirror(pm, {
        schema: strict,
        nodeHandlers: handlers as never,
        markHandlers: handlers as never,
      });
      return String(
        unified()
          .use(remarkGfm)
          .use(remarkStringify, { ...CANONICAL_STRINGIFY_OPTIONS })
          .stringify(md),
      );
    };

    // The three losses, pinned by their exact output.
    expect(await roundTrip('>\n')).toBe('> \\\n>\n');
    expect(await roundTrip('-\n')).toBe('- \\\n');
    expect(await roundTrip('1.\n')).toBe('1. \\\n');
  });
});
