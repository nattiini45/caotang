/**
 * The §3 Caotang ProseMirror schema, transcribed from [editor-engine.md] §3.1 (nodes) and §3.2 (marks).
 *
 * `packages/editor-audit/src/schema.ts` is a deliberate second copy: neither imports the other (a gate
 * that imports what it gates cannot report a defect), and `test/schema-parity.test.ts` compares them
 * behaviourally. `test/spec-parity.test.ts` reads §3.1/§3.2 out of the spec and compares them here.
 * Three readings it settled (docs/decisions.md):
 *
 * 1. `list_item` declares §3.1's `listitem` group, so a future `listitem+` expression matches.
 * 2. `image.src` and `link.href` carry no default: that is how ProseMirror spells *required*.
 * 3. `paragraph`/`heading` are `inline*` and `code_block` is `text*`. A literal `text` does not build
 *    ("Only non-generatable nodes (text) in a required position"), and `inline+` makes `createAndFill`
 *    add an empty text node that breaks the round trip of `>` and a one-item list.
 */
import { Schema } from '@tiptap/pm/model';

export const caotangSchema = new Schema({
  nodes: {
    // `provenance` is editor-only state (source-provenance.ts); its default is `undefined`, not `null`, so a
    // document with none has the attrs, JSON and equality it had before the attr existed.
    // `block+ footnote_definition*`: the notes are the document's tail, held by the schema (#270).
    doc: { content: 'block+ footnote_definition*', attrs: { provenance: { default: undefined } } },
    paragraph: { group: 'block', content: 'inline*' },
    heading: {
      group: 'block',
      content: 'inline*',
      attrs: { level: { default: 1 } },
      defining: true,
    },
    blockquote: { group: 'block', content: 'block+', defining: true },
    // §3.1's names (`bullet_list`), not Tiptap's (`bulletList`): the §3.3 handler table is keyed on them.
    bullet_list: { group: 'block', content: 'list_item+', defining: true },
    ordered_list: {
      group: 'block',
      content: 'list_item+',
      attrs: { start: { default: 1 } },
      defining: true,
    },
    list_item: { group: 'listitem', content: 'block+' },
    horizontal_rule: { group: 'block' },
    code_block: {
      group: 'block',
      content: 'text*',
      marks: '',
      code: true,
      defining: true,
      attrs: { language: { default: null } },
    },
    hard_break: { group: 'inline', inline: true, selectable: false },
    image: {
      group: 'inline',
      inline: true,
      draggable: true,
      attrs: {
        // §3.1: `src: string` (required), `alt?`, `title?`.
        src: {},
        alt: { default: null },
        title: { default: null },
        // Editor-only: the id of the reference this image was parsed from (source-provenance.ts).
        prov: { default: undefined },
      },
    },
    // #270: GFM footnotes. `label` is the writer's spelling (`1`, `note`), required; numeric labels
    // re-flow (`footnotes.ts`). A definition only stands in the document's tail (see `doc`).
    footnote_reference: {
      group: 'inline',
      inline: true,
      atom: true,
      selectable: true,
      attrs: { label: {} },
    },
    footnote_definition: {
      content: 'block+',
      defining: true,
      isolating: true,
      attrs: { label: {} },
    },
    text: { group: 'inline' },
  },
  marks: {
    em: {},
    strong: {},
    strike: {},
    code: {},
    link: {
      attrs: {
        // §3.2: `href: string` (required), `title?: string`.
        href: {},
        title: { default: null },
        // Editor-only: the id of the reference this run was parsed from (source-provenance.ts). Runs from different references are
        // different marks, so two adjacent references are never merged into one link.
        prov: { default: undefined },
      },
      inclusive: false,
    },
  },
});
