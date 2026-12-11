/**
 * The §3 Caotang ProseMirror schema for the Tiptap preflight — not the editor's (`@caotang/editor`), but the minimum the
 * corpus needs to run through remark-prosemirror. Transcribed from editor-engine.md §3.1/§3.2, names included (`bullet_list`,
 * not Tiptap's `bulletList`), because §3.3's handler table is keyed on them; `schema-parity.test.ts` checks it.
 */
import { Schema } from '@tiptap/pm/model';

export const caotangSchema = new Schema({
  nodes: {
    // §3.1 since #270: notes are the document's tail. The handler table still registers no footnote handler.
    doc: { content: 'block+ footnote_definition*' },
    paragraph: { group: 'block', content: 'inline*' },
    heading: {
      group: 'block',
      content: 'inline*',
      attrs: { level: { default: 1 } },
      defining: true,
    },
    blockquote: { group: 'block', content: 'block+', defining: true },
    bullet_list: { group: 'block', content: 'list_item+', defining: true },
    ordered_list: {
      group: 'block',
      content: 'list_item+',
      attrs: { start: { default: 1 } },
      defining: true,
    },
    list_item: { content: 'block+' },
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
        src: { default: null },
        alt: { default: null },
        title: { default: null },
      },
    },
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
        href: { default: null },
        title: { default: null },
      },
      inclusive: false,
    },
  },
});
