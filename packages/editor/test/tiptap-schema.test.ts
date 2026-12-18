/**
 * The live editor's schema is §3's schema, checked on the schema Tiptap builds from `caotangExtensions()` (with no element, so no
 * DOM) against `caotangSchema`, field by field: names, mark rank, groups, content, flags and attributes, read from both sides.
 *
 * The one allowance is named: `bullet_list` and `ordered_list` may carry the extra group token `list`, which `isList` in
 * `@tiptap/core` needs; any other extra group is reported. The controls: the stock Tiptap names must be reported, and a link at
 * Tiptap's default priority must be reported as a mark-order divergence, since mark rank is what changes saved bytes.
 */
import { Editor } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import Bold from '@tiptap/extension-bold';
import BulletList from '@tiptap/extension-bullet-list';
import Document from '@tiptap/extension-document';
import Italic from '@tiptap/extension-italic';
import Link from '@tiptap/extension-link';
import ListItem from '@tiptap/extension-list-item';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import { describe, expect, it } from 'vitest';
import { caotangSchema } from '../src/schema.js';
import { caotangExtensions } from '../src/tiptap/extensions.js';

/** §3.1's names that are allowed to carry the extra `list` group token. */
const LIST_GROUP_ALLOWANCE = new Set(['bullet_list', 'ordered_list']);

/** Build the live schema through Tiptap, with no element, so no DOM is needed. */
const liveSchemaOf = (extensions: ReturnType<typeof caotangExtensions>): Schema => {
  const editor = new Editor({
    element: null,
    extensions,
    injectCSS: false,
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
  });
  const schema = editor.schema;
  editor.destroy();
  return schema;
};

const tokens = (group: string | undefined): string[] => (group ?? '').split(' ').filter(Boolean);

/** Whether an attribute spec carries an own `default`, which is what makes it optional. */
const hasDefault = (spec: object): boolean => Object.prototype.hasOwnProperty.call(spec, 'default');

/** An attribute spec's default, as JSON. */
const defaultOf = (spec: object): string | undefined => JSON.stringify((spec as { default?: unknown }).default);

/**
 * Every field the comparison reads, as a list of human-readable divergences. An
 * empty list means the two schemas agree on everything measured here.
 */
const divergencesOf = (live: Schema, caotang: Schema): string[] => {
  const out: string[] = [];
  const liveNodes = Object.keys(live.nodes);
  const caotangNodes = Object.keys(caotang.nodes);
  for (const name of caotangNodes) if (!live.nodes[name]) out.push(`node ${name}: missing from the live schema`);
  for (const name of liveNodes) if (!caotang.nodes[name]) out.push(`node ${name}: not in §3.1`);

  const liveMarkOrder = Object.keys(live.marks);
  const caotangMarkOrder = Object.keys(caotang.marks);
  if (liveMarkOrder.join(',') !== caotangMarkOrder.join(',')) {
    out.push(`mark order: live [${liveMarkOrder.join(', ')}] vs §3.2 [${caotangMarkOrder.join(', ')}]`);
  }

  for (const name of caotangNodes) {
    const caotangSpec = caotang.nodes[name]!.spec;
    const liveType = live.nodes[name];
    if (!liveType) continue;
    const liveSpec = liveType.spec;
    const caotangGroups = tokens(caotangSpec.group);
    const liveGroups = tokens(liveSpec.group);
    const missing = caotangGroups.filter((t) => !liveGroups.includes(t));
    const extra = liveGroups.filter((t) => !caotangGroups.includes(t));
    if (missing.length > 0) out.push(`node ${name}: group ${missing.join(' ')} missing`);
    if (extra.length > 0 && !(LIST_GROUP_ALLOWANCE.has(name) && extra.join(' ') === 'list')) {
      out.push(`node ${name}: unexpected group token ${extra.join(' ')}`);
    }
    if ((caotangSpec.content ?? '') !== (liveSpec.content ?? '')) {
      out.push(`node ${name}: content "${liveSpec.content ?? ''}" vs §3.1 "${caotangSpec.content ?? ''}"`);
    }
    if ((caotangSpec.marks ?? '') !== (liveSpec.marks ?? '')) {
      out.push(`node ${name}: marks "${liveSpec.marks ?? ''}" vs "${caotangSpec.marks ?? ''}"`);
    }
    const flags: Array<[string, boolean, boolean]> = [
      ['inline', !!caotangSpec.inline, !!liveSpec.inline],
      ['atom', !!caotangSpec.atom, !!liveSpec.atom],
      ['selectable', caotangSpec.selectable !== false, liveSpec.selectable !== false],
      ['draggable', !!caotangSpec.draggable, !!liveSpec.draggable],
      ['code', !!caotangSpec.code, !!liveSpec.code],
      ['defining', !!caotangSpec.defining, !!liveSpec.defining],
      ['isolating', !!caotangSpec.isolating, !!liveSpec.isolating],
    ];
    for (const [flag, want, got] of flags) {
      if (want !== got) out.push(`node ${name}: ${flag} ${got} vs §3.1 ${want}`);
    }
    out.push(...attrDivergences(`node ${name}`, caotangSpec.attrs, liveSpec.attrs));
  }

  for (const name of caotangMarkOrder) {
    const caotangSpec = caotang.marks[name]!.spec;
    const liveType = live.marks[name];
    if (!liveType) {
      out.push(`mark ${name}: missing from the live schema`);
      continue;
    }
    const liveSpec = liveType.spec;
    // ProseMirror's default for an absent `excludes` is the mark itself, so the
    // effective exclusion is compared rather than the literal, which the code mark
    // spells out as `'code'`.
    const effective = (excludes: string | undefined): string => excludes ?? name;
    if (effective(liveSpec.excludes) !== effective(caotangSpec.excludes)) {
      out.push(`mark ${name}: excludes ${effective(liveSpec.excludes)} vs §3.2 ${effective(caotangSpec.excludes)}`);
    }
    // ProseMirror treats an absent `inclusive` as true, so compare the effective value.
    if ((liveSpec.inclusive ?? true) !== (caotangSpec.inclusive ?? true)) {
      out.push(`mark ${name}: inclusive ${String(liveSpec.inclusive)} vs §3.2 ${String(caotangSpec.inclusive)}`);
    }
    if (!!liveSpec.code !== !!caotangSpec.code) out.push(`mark ${name}: code flag differs`);
    out.push(...attrDivergences(`mark ${name}`, caotangSpec.attrs, liveSpec.attrs));
  }
  return out;
};

/** Attribute names, and for each name whether it has a default and what it is. */
const attrDivergences = (
  where: string,
  caotang: Record<string, object> | undefined,
  live: Record<string, object> | undefined,
): string[] => {
  const out: string[] = [];
  const want = caotang ?? {};
  const got = live ?? {};
  for (const name of Object.keys(want)) {
    if (!(name in got)) {
      out.push(`${where}: attr ${name} missing`);
      continue;
    }
    const w = want[name]!;
    const g = got[name]!;
    if (hasDefault(w) !== hasDefault(g)) {
      out.push(`${where}: attr ${name} ${hasDefault(g) ? 'has' : 'lacks'} a default, §3 says ${hasDefault(w) ? 'optional' : 'required'}`);
    } else if (hasDefault(w) && defaultOf(w) !== defaultOf(g)) {
      out.push(`${where}: attr ${name} default ${defaultOf(g)} vs §3 ${defaultOf(w)}`);
    }
  }
  for (const name of Object.keys(got)) if (!(name in want)) out.push(`${where}: attr ${name} not in §3`);
  return out;
};

describe('the live Tiptap schema is §3’s schema', () => {
  const live = liveSchemaOf(caotangExtensions());

  it('builds every §3.1 node and every §3.2 mark, and nothing else', () => {
    expect(Object.keys(live.nodes).sort()).toEqual(Object.keys(caotangSchema.nodes).sort());
    expect(Object.keys(live.marks).sort()).toEqual(Object.keys(caotangSchema.marks).sort());
  });

  it('agrees with §3 on every measured field, bar the one allowance named in this file', () => {
    expect(divergencesOf(live, caotangSchema)).toEqual([]);
  });

  it('gives the list nodes the §3.1 group, and only the one extra token the toggle commands need', () => {
    expect(tokens(live.nodes['bullet_list']!.spec.group)).toEqual(['block', 'list']);
    expect(tokens(live.nodes['ordered_list']!.spec.group)).toEqual(['block', 'list']);
    expect(tokens(live.nodes['paragraph']!.spec.group)).toEqual(['block']);
  });

  it('reads the mark rank from the mark order, which is what changes saved bytes', () => {
    expect(Object.keys(live.marks)).toEqual(['em', 'strong', 'strike', 'code', 'link']);
  });

  it('control: the stock Tiptap names are reported as not in §3.1, and §3.1’s names as missing', () => {
    const stock = liveSchemaOf([Document, Paragraph, Text, BulletList, ListItem]);
    const report = divergencesOf(stock, caotangSchema);
    expect(report).toContain('node bulletList: not in §3.1');
    expect(report).toContain('node bullet_list: missing from the live schema');
  });

  it('control: a link at Tiptap’s default priority is reported as a mark-order divergence', () => {
    const unranked = liveSchemaOf([Document, Paragraph, Text, Italic.extend({ name: 'em' }), Bold.extend({ name: 'strong' }), Link]);
    const report = divergencesOf(unranked, caotangSchema);
    expect(report.some((line) => line.startsWith('mark order:'))).toBe(true);
  });
});

describe('the focus extension set — what each entry is for', () => {
  it('mounts no character counter, because nothing reads one', () => {
    // §9's counts are the store's `countBody` over the body projection, pinned in `tiptap-adapter.test.ts`. CharacterCount was a
    // second, different rule (it misses the blockquote marker §9 counts) that nobody read, recomputed on every transaction. The
    // claim is on the mounted set: an extension that is mounted and read nowhere costs the transaction it runs on.
    const names = caotangExtensions({ role: 'focus' }).map((extension) => extension.name);
    expect(names).not.toContain('characterCount');
  });

  it('still mounts the extensions §10 does name, so the removal is not a shortcut', () => {
    // The control for the assertion above: a set that mounted nothing would satisfy it.
    const names = caotangExtensions({ role: 'focus' }).map((extension) => extension.name);
    for (const expected of [
      'listKeymap',
      'dropCursor',
      'gapCursor',
      'placeholder',
      'undoRedo',
      'caotangPaste',
    ]) {
      expect(names, expected).toContain(expected);
    }
  });
});
