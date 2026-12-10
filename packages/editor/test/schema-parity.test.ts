/**
 * The product's schema and the audit's are behaviourally equivalent, proven here; otherwise the
 * audit's 59-construct result table stops being evidence about the product. `src/` never imports the
 * audit. The two are separate constructions and nothing here compares by identity.
 *
 * Compared: node and mark names, attr names, content expressions, and the document the same Markdown
 * produces under each. Not compared: groups (`list_item`'s `listitem`, checked against the spec in
 * `spec-parity.test.ts`) and attr optionality (`image.src`/`link.href` are required in the product);
 * the tree comparison shows both inert for the exact class. `SUBSET` hand-copies `pipeline.test.ts`'s
 * `EXACT` bodies, and the test is named for that list only.
 */
import { Schema } from '@tiptap/pm/model';
import type { MarkSpec, NodeSpec } from '@tiptap/pm/model';
import type { Node as PmNode } from '@tiptap/pm/model';
import { describe, expect, it } from 'vitest';
import { caotangSchema as auditSchema } from '@caotang/editor-audit';

import { parse, caotangSchema } from '../src/index.js';

const SUBSET = [
  'plain paragraph\n',
  '# Heading one\n',
  '### Heading three\n',
  '#\n',
  '> quoted line\n',
  '>\n',
  '- one\n- two\n',
  '-\n',
  '1. one\n2. two\n',
  '1.\n',
  '3. three\n',
  '***\n',
  '```js\nconst a = 1;\n```\n',
  '```\nplain\n```\n',
  'line one  \nline two\n',
  '![alt text](img/scene.png)\n',
  '_emphasis_\n',
  '**strong**\n',
  '~~struck~~\n',
  '`inline code`\n',
  '[link text](https://caotang.app)\n',
  '[link text](https://caotang.app "Title")\n',
];

/** A document as data, attr values included and ordered by child index. */
const shapeOf = (node: PmNode): unknown =>
  [
    node.type.name,
    node.attrs,
    node.marks.map((m) => [m.type.name, m.attrs]).sort(),
    node.text,
    node.children.map(shapeOf),
  ].filter((part) => part !== null && part !== undefined);

/**
 * Attrs the product carries for the editor's own state (source-provenance.ts) and the audit does not.
 * A test below asserts each exists.
 */
const EDITOR_ONLY_ATTRS: ReadonlySet<string> = new Set(['doc.provenance', 'image.prov', 'link.prov']);

/** Build the product's schema again with node specs changed, for the control. */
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

/** The differences between two schemas, returned rather than asserted so the controls can call it. */
const differences = (a: Schema, b: Schema): string[] => {
  const out: string[] = [];
  const attrNames = (spec: { attrs?: object | undefined }, owner: string): string =>
    Object.keys(spec.attrs ?? {})
      .filter((name) => !EDITOR_ONLY_ATTRS.has(`${owner}.${name}`))
      .sort()
      .join(',');
  const sameAttrs = (label: string, name: string, left: { attrs?: object }, right: { attrs?: object }): void => {
    const leftAttrs = attrNames(left, name);
    const rightAttrs = attrNames(right, name);
    if (leftAttrs !== rightAttrs) out.push(`${label}${name}: attrs [${leftAttrs}] vs [${rightAttrs}]`);
  };
  const each = <T>(left: Record<string, T>, right: Record<string, T>, label: string, both: (name: string, l: T, r: T) => void): void => {
    for (const name of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
      const l = left[name];
      const r = right[name];
      if (l && r) both(name, l, r);
      else out.push(`${label}${name}: present in only one schema`);
    }
  };
  each(a.nodes, b.nodes, '', (name, left, right) => {
    const leftContent = (left.spec.content ?? '').trim();
    const rightContent = (right.spec.content ?? '').trim();
    if (leftContent !== rightContent) {
      out.push(`${name}: content ${JSON.stringify(rightContent)} vs ${JSON.stringify(leftContent)}`);
    }
    sameAttrs('', name, left.spec, right.spec);
  });
  each(a.marks, b.marks, 'mark ', (name, left, right) => sameAttrs('mark ', name, left.spec, right.spec));
  return out;
};

describe('the product schema and the audit schema', () => {
  it('are two different objects, so no comparison below can be an identity check', () => {
    expect(caotangSchema).not.toBe(auditSchema);
    expect(caotangSchema.nodes.paragraph).not.toBe(auditSchema.nodes.paragraph);
    expect(caotangSchema.spec).not.toBe(auditSchema.spec);
  });

  it('carry the editor-only attrs the comparison leaves out, and the audit does not', () => {
    expect(caotangSchema.nodes.doc!.spec.attrs).toHaveProperty('provenance');
    expect(caotangSchema.nodes.image!.spec.attrs).toHaveProperty('prov');
    expect(caotangSchema.marks.link!.spec.attrs).toHaveProperty('prov');
    expect(auditSchema.nodes.doc!.spec.attrs ?? {}).not.toHaveProperty('provenance');
    expect(auditSchema.nodes.image!.spec.attrs).not.toHaveProperty('prov');
  });

  it('agree on node names, mark names, attr names and content expressions', () => {
    expect(differences(caotangSchema, auditSchema)).toEqual([]);
  });

  it('CONTROL: the comparator detects a deliberate divergence', () => {
    // Applied to a rebuilt copy, and asserted to have taken: a comparator that reports nothing because
    // nothing changed cannot be told from one that cannot fail.
    const mutated = rebuild((nodes) => {
      const { hard_break: _drop, ...rest } = nodes;
      nodes.lineBreak = { ...nodes.hard_break! };
      for (const [name, spec] of Object.entries(rest)) nodes[name] = spec;
      delete nodes.hard_break;
    });
    expect(mutated.nodes.hard_break, 'the mutation must have applied').toBeUndefined();
    expect(mutated.nodes.lineBreak).toBeTruthy();
    const found = differences(caotangSchema, mutated);
    expect(found).toEqual(['hard_break: present in only one schema', 'lineBreak: present in only one schema']);
  });

  it('CONTROL: the comparator detects a content-expression divergence', () => {
    // `paragraph*` builds for a `block` node, unlike `text`, which the constructor refuses.
    const mutated = rebuild((nodes) => {
      nodes.code_block = { ...nodes.code_block!, content: 'paragraph*' };
    });
    expect(mutated.nodes.code_block!.spec.content).toBe('paragraph*');
    expect(differences(caotangSchema, mutated)).toEqual([
      'code_block: content "paragraph*" vs "text*"',
    ]);
  });
});

describe('the same Markdown produces the same ProseMirror document under both', () => {
  it('every construct in this file’s SUBSET has an identical document shape under both', async () => {
    // The audit's own `parse`, so its schema and its handler table are both on the other side.
    const { parse: auditParse } = await import('@caotang/editor-audit');
    for (const body of SUBSET) {
      const mine = shapeOf(await parse(body));
      const theirs = shapeOf(await auditParse(body));
      expect(theirs, `document shape for ${JSON.stringify(body)}`).toEqual(mine);
    }
  });

  it('the two known textual differences are inert across the whole class', async () => {
    // Facts about the two schemas, so a change that starts to matter fails here.
    expect(caotangSchema.nodes.list_item!.spec.group).toBe('listitem');
    expect(auditSchema.nodes.list_item!.spec.group).toBeUndefined();
    expect(caotangSchema.nodes.image!.spec.attrs?.src).not.toHaveProperty('default');
    expect(auditSchema.nodes.image!.spec.attrs?.src).toHaveProperty('default', null);
    // Inert: the exact class never constructs an image without a value.
    for (const body of SUBSET) {
      const pm = await parse(body);
      pm.descendants((node) => {
        if (node.type.name !== 'image') return;
        expect(typeof node.attrs.src, `image src for ${JSON.stringify(body)}`).toBe('string');
      });
    }
  });
});
